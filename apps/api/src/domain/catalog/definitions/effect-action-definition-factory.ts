import { createMarkerReference } from "./marker-reference.js";
import { createMarkerCountCondition } from "./marker-count-condition.js";
import { STAT_KINDS } from "./catalog-enums.js";
import type {
  ActionKind,
  DamageModDirection,
  DamageType,
  EffectImmunityCategory,
  ResourceKind,
  ResourceModifyOperation,
  StatKind,
} from "./catalog-enums.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createMarkerId,
  createSkillDefinitionId,
  type EffectActionDefinitionId,
} from "./catalog-ids.js";
import {
  COMPARISON_OPERATORS,
  TARGET_STATE_FIELD_TYPES,
  type JsonPrimitive,
} from "./condition-definition.js";
import {
  createDurationDefinition,
  type DurationDefinition,
  type DurationDefinitionInput,
} from "./duration-definition.js";
import {
  EFFECT_ACTION_KINDS,
  type EffectActionDefinition,
  type EffectActionDefinitionInput,
  type EffectActionKind,
  type EffectActionPayload,
} from "./effect-action-definition.js";
import {
  CONTINUOUS_DAMAGE_KINDS,
  CONTINUOUS_HEAL_EVALUATIONS,
  COOLDOWN_MANIPULATION_OPERATIONS,
  DAMAGE_MOD_STATE_FIELDS,
  DAMAGE_MOD_UNIT_REFERENCES,
  HP_RATIO_COMPARISON_EVALUATIONS,
  REFLECT_TIMINGS,
  RESOURCE_CAPACITY_OPERATIONS,
  RESOURCE_GAIN_SOURCES,
  STAT_MOD_STACKING_MODES,
  STATUS_AILMENT_KINDS,
  STATUS_KINDS,
  DEATH_SURVIVAL_HEAL_TIMINGS,
  type ConfusionDefinition,
  type DamageBonusHits,
  type DamageSelfMarkerHits,
  type GrantedEffectReferences,
  type DeathSurvivalHealTiming,
  type DamageModConditionDefinition,
  type DamageThreshold,
  type DamageToHealDefinition,
  type MarkerStackDecayDefinition,
  type ResourceGainSource,
  type ShieldDecayDefinition,
  type StatModStackingMode,
} from "./effect-action-payload.js";
import {
  createFormulaDefinition,
  referencesHitPointRatio,
  type FormulaDefinition,
  type FormulaDefinitionInput,
} from "./formula-definition.js";
import { isHitPointShareDamage } from "./hit-point-share-damage.js";
import { createTargetReference, type TargetReferenceInput } from "./references.js";
import { deepFreeze } from "../../shared/deep-freeze.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertArray,
  assertBoolean,
  assertEnumValue,
  assertFinite,
  assertInteger,
  assertKnownKeys,
  assertNonEmptyArray,
  assertNullableInteger,
  assertRange,
} from "../../shared/validate.js";

const DAMAGE_TYPES = ["PHYSICAL", "EN"] as const;
/** `ShieldDecayDefinition.owner`は`DurationTimeLimit.owner`と同じ値集合を共有する。 */
const SHIELD_DECAY_OWNERS = ["EFFECT_TARGET", "EFFECT_SOURCE", "BATTLE"] as const;
const CRITICAL_MODES = ["NORMAL", "GUARANTEED", "PREVENTED"] as const;
const ACCURACY_MODES = ["NORMAL", "GUARANTEED"] as const;
const RESOURCE_KINDS = ["AP", "PP", "EX_GAUGE", "HP"] as const;
const RESOURCE_OPERATIONS = ["ADD", "SET", "SET_TO_MAX", "DISTRIBUTE"] as const;
/** Issue #185: `APPLY_RESOURCE_GAIN_MOD`はEXゲージ増加（R-ACT-03）だけを合成対象にする。 */
const RESOURCE_GAIN_MOD_RESOURCE_KINDS = ["EX_GAUGE"] as const;
const STAT_VALUE_TYPES = ["RATIO", "FIXED"] as const;
const STACKING_MODES = ["STACKABLE"] as const;
/**
 * R-EFF-05: 重複上限（`max`）を宣言できるのは`APPLY_STAT_MOD`だけである。重複なし
 * （`NON_STACKABLE`）を受理する種別は`effect-action-payload.ts`の
 * `STAT_MOD_STACKING_MODES`を参照。
 */
const STAT_MOD_STACKING_ALLOWED_KEYS = ["mode", "max"] as const;
const DAMAGE_MOD_DIRECTIONS = ["OUTGOING", "INCOMING"] as const;
const ACTION_KINDS = ["DAMAGE", "DEBUFF", "ANY"] as const;
const EFFECT_IMMUNITY_CATEGORIES = [
  "BUFF",
  "DEBUFF",
  "STATUS",
  "MARKER",
  "DAMAGE_MOD",
  "SHIELD",
  "SUBUNIT",
  "SPECIFIC_EFFECT",
] as const;
/** DMG-007（Issue #187）: `APPLY_DAMAGE_LINK.polarity`。`EFFECT_IMMUNITY.polarity`も同じ値集合を使う。 */
const DAMAGE_BONUS_HITS_ALLOWED_KEYS = ["markerId", "markerIds", "perStack", "max"] as const;
const DAMAGE_SELF_MARKER_HITS_ALLOWED_KEYS = [
  "markerId",
  "formula",
  "max",
  "precedingEffects",
] as const;
const DAMAGE_LINK_POLARITIES = ["BUFF", "DEBUFF"] as const;
const MARKER_STACK_POLICIES = ["ADD", "KEEP_EXISTING", "REFRESH", "REPLACE"] as const;
const OVERHEAL_POLICIES = ["DISCARD"] as const;
/** HEAL_DISTRIBUTE（M7-005、Issue #184）。`MODIFY_RESOURCE.operation: DISTRIBUTE`のHEAL版。 */
const HEAL_DISTRIBUTION_POLICIES = ["NONE", "EVEN"] as const;

const PAYLOAD_ALLOWED_KEYS: Record<EffectActionKind, readonly string[]> = {
  DAMAGE: [
    "damageType",
    "formula",
    "hitCount",
    "bonusHits",
    "selfMarkerHits",
    "critical",
    "accuracy",
    "piercing",
    "damageModifiers",
    "damageCap",
    "link",
    "hitConfirmedEffects",
    "continueHitsAfterTargetDefeated",
  ],
  HEAL: ["formula", "overheal", "distribution"],
  APPLY_CONTINUOUS_HEAL: ["formula", "timing", "evaluation", "duration"],
  APPLY_CONTINUOUS_DAMAGE: ["continuousDamageKind", "damageType", "formula", "timing", "duration"],
  APPLY_STAT_MOD: ["stat", "valueType", "formula", "stacking", "duration"],
  APPLY_DAMAGE_MOD: [
    "direction",
    "damageType",
    "formula",
    "condition",
    "damageThreshold",
    "guard",
    "stacking",
    "duration",
  ],
  APPLY_PIERCING_MOD: [
    "defenseIgnoreRate",
    "shieldIgnoreRate",
    "damageReductionIgnoreRate",
    "stacking",
    "duration",
  ],
  APPLY_HEALING_MOD: ["direction", "formula", "stacking", "duration"],
  APPLY_HEALING_LINK: ["transferTo", "transferRate", "duration"],
  MODIFY_RESOURCE: ["resource", "operation", "formula", "bounds"],
  MODIFY_RESOURCE_CAPACITY: ["resource", "operation", "formula", "duration", "raiseCurrent"],
  APPLY_STATUS: [
    "status",
    "duration",
    "probability",
    "appliesTo",
    "damageAmplificationOnBreak",
    "damageThreshold",
    "confusion",
    "damageToHeal",
  ],
  APPLY_SHIELD: ["formula", "duration", "shieldType", "decay"],
  REMOVE_EFFECTS: ["categories", "effectActionDefinitionIds", "maxRemovals", "damageModDirections"],
  EFFECT_IMMUNITY: [
    "categories",
    "effectActionDefinitionIds",
    "statusKinds",
    "statKinds",
    "polarity",
    "duration",
    "maxBlocks",
  ],
  APPLY_MARKER: ["markerId", "stack", "duration", "decay"],
  REMOVE_MARKER: ["markerId", "count"],
  APPLY_DEATH_SURVIVAL: ["trigger", "survivalHp", "healAfterSurvival", "healTiming", "duration"],
  APPLY_TARGET_REDIRECT: ["redirectTo", "appliesTo", "duration"],
  APPLY_COVER: ["coverer", "damageShareRate", "guardRate", "appliesTo", "duration"],
  APPLY_REFLECT: ["reflectTo", "formula", "timing", "allowRecursiveReflect", "duration"],
  APPLY_DAMAGE_LINK: ["linkTo", "linkRate", "polarity", "duration"],
  APPLY_SUBUNIT: ["durability", "additionalDamage", "duration"],
  COOLDOWN_MANIPULATION: ["targetSkillDefinitionId", "operation", "amount"],
  APPLY_ATTACK_DAMAGE_BONUS: ["formula", "duration"],
  APPLY_FOLLOW_UP_ATTACK: ["damage", "onHitEffect", "onHitEffects", "duration"],
  APPLY_RESOURCE_GAIN_MOD: ["resource", "gainSources", "rateDelta", "stacking", "duration"],
  APPLY_SKILL_POWER_MOD: ["rateDelta", "stacking", "duration"],
  APPLY_SHIELD_DAMAGE_MOD: ["formula", "stacking", "duration"],
  APPLY_SKILL_POWER_BONUS: ["powerDelta", "stacking", "duration"],
};

const DAMAGE_CRITICAL_ALLOWED_KEYS = ["mode"] as const;
const DAMAGE_ACCURACY_ALLOWED_KEYS = ["mode"] as const;
const DAMAGE_PIERCING_ALLOWED_KEYS = [
  "defenseIgnoreRate",
  "shieldIgnoreRate",
  "damageReductionIgnoreRate",
] as const;
const LINK_ALLOWED_KEYS = ["enabled"] as const;
const TIMING_ALLOWED_KEYS = ["eventType", "targetSelector"] as const;
const STACKING_ALLOWED_KEYS = ["mode"] as const;
const BOUNDS_ALLOWED_KEYS = ["min", "max"] as const;
const APPLIES_TO_ACTION_KINDS_ALLOWED_KEYS = ["actionKinds"] as const;
const APPLIES_TO_INCOMING_ACTION_KINDS_ALLOWED_KEYS = ["incomingActionKinds"] as const;
const STACK_ALLOWED_KEYS = ["policy", "max"] as const;
const TRIGGER_LETHAL_ALLOWED_KEYS = ["lethalDamageOnly"] as const;
const SUBUNIT_FORMULA_HOLDER_ALLOWED_KEYS = ["formula"] as const;
/**
 * DMG-005（Issue #190、R-SUB-02）: `additionalDamage`だけは`formula`のほかに
 * 自身のダメージタイプと追加デバフ参照を持てる（`durability`は`formula`のまま）。
 */
const SUBUNIT_ADDITIONAL_DAMAGE_ALLOWED_KEYS = ["formula", "damageType", "debuff"] as const;
const SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF_ALLOWED_KEYS = ["effectActionDefinitionId"] as const;
/** R-FUP-01（Issue #474）: `APPLY_FOLLOW_UP_ATTACK`のネストfield。 */
const FOLLOW_UP_ATTACK_DAMAGE_ALLOWED_KEYS = ["damageType", "formula"] as const;
const FOLLOW_UP_ATTACK_ON_HIT_EFFECT_ALLOWED_KEYS = ["effectActionDefinitionId"] as const;
const DAMAGE_THRESHOLD_ALLOWED_KEYS = ["op", "formula"] as const;
/** R-CFS-02（DMG-009、Issue #193）: `APPLY_STATUS.confusion`が持てるfield。 */
const CONFUSION_ALLOWED_KEYS = ["damageReductionRate", "lowAttackBaseDamageRate"] as const;
/** R-DTH-01（DMG-009、Issue #193）: `APPLY_STATUS.damageToHeal`が持てるfield。 */
const DAMAGE_TO_HEAL_ALLOWED_KEYS = ["healRate"] as const;

/**
 * `damageThreshold {op, formula}`を検証・構築する。G-06（`APPLY_STATUS`の
 * `DAMAGE_IMMUNITY`）とR-DMG-07（`APPLY_DAMAGE_MOD`の`direction: INCOMING`）が
 * 同じ構造・同じ比較演算子を共有する。
 */
function createDamageThresholdField(
  raw: { op?: string; formula?: FormulaDefinitionInput },
  path: string,
): DamageThreshold {
  assertKnownKeys(raw, DAMAGE_THRESHOLD_ALLOWED_KEYS, path);
  const op = requireField(raw.op, `${path}.op`);
  assertEnumValue(op, COMPARISON_OPERATORS, `${path}.op`);
  return { op, formula: createFormulaField(raw, "formula", path) };
}

/**
 * R-DMG-09: `APPLY_DAMAGE_MOD.guard`を検証する。ガードは被弾側が受けるダメージにだけ掛かる
 * 独立倍率`1 + 値`であり、倍率が[0, 1)に収まらない定義（増加・0%・100%超）は「ガード」と
 * 呼べないため拒否する。値は付与時点に一度だけ評価されるため、固定値以外を許すと倍率の
 * 範囲を読み込み時点で保証できない。閾値付き補正（R-DMG-07）は入射ダメージ確定後の
 * 別経路の独立倍率であり、同じ定義が両方の経路に属することはできない。
 */
function createDamageModGuardField(
  payload: Record<string, unknown>,
  direction: DamageModDirection,
  damageThresholdRaw: unknown,
  path: string,
): boolean {
  const raw = payload["guard"];
  if (raw === undefined) {
    return false;
  }
  if (typeof raw !== "boolean") {
    throw new DomainValidationError(`${path}.guard`, `must be a boolean, got ${typeof raw}`);
  }
  if (!raw) {
    return false;
  }
  if (direction !== "INCOMING") {
    throw new DomainValidationError(
      `${path}.guard`,
      `is only meaningful for direction "INCOMING", got "${direction}"`,
    );
  }
  if (damageThresholdRaw !== undefined) {
    throw new DomainValidationError(`${path}.guard`, "cannot be combined with damageThreshold");
  }
  const formula = payload["formula"] as { kind?: unknown; value?: unknown } | undefined;
  if (
    formula?.kind !== "CONSTANT" ||
    typeof formula.value !== "number" ||
    !(formula.value >= -1 && formula.value < 0)
  ) {
    throw new DomainValidationError(
      `${path}.formula`,
      "must be a CONSTANT within [-1, 0) when guard is true",
    );
  }
  return true;
}

/**
 * R-INT-01 #5: 回復を持たない致死耐えに回復時点だけを書いても意味を持たないため、
 * 書き誤りとして拒否する。
 */
function createDeathSurvivalHealTiming(
  raw: string | undefined,
  withoutHeal: boolean,
  path: string,
): DeathSurvivalHealTiming {
  if (raw === undefined) {
    return "ON_SURVIVAL";
  }
  if (withoutHeal) {
    throw new DomainValidationError(path, "requires healAfterSurvival");
  }
  assertEnumValue(raw, DEATH_SURVIVAL_HEAL_TIMINGS, path);
  return raw;
}

function requireField<T>(value: T | undefined, path: string): T {
  if (value === undefined) {
    throw new DomainValidationError(path, "is required");
  }
  return value;
}

function requireRate(value: number | undefined, path: string): number {
  const v = requireField(value, path);
  assertFinite(v, path);
  if (v < 0 || v > 1) {
    throw new DomainValidationError(path, `must be within [0, 1], got ${v}`);
  }
  return v;
}

function createFormulaField(
  payload: Record<string, unknown>,
  key: string,
  path: string,
): FormulaDefinition {
  const value = payload[key] as FormulaDefinitionInput | undefined;
  return createFormulaDefinition(
    requireField(value, `${path}.${key}`),
    `${path}.${key}`,
    undefined,
  );
}

function createDurationField(payload: Record<string, unknown>, path: string): DurationDefinition {
  const value = payload["duration"] as DurationDefinitionInput | undefined;
  return createDurationDefinition(
    requireField(value, `${path}.duration`),
    `${path}.duration`,
    undefined,
  );
}

const DAMAGE_MOD_CONDITION_KINDS = [
  "TRUE",
  "AND",
  "OR",
  "NOT",
  "UNIT_STATE",
  "UNIT_HAS_MARKER",
  "HP_RATIO_COMPARISON",
] as const;

const DAMAGE_MOD_CONDITION_ALLOWED_KEYS: Record<
  (typeof DAMAGE_MOD_CONDITION_KINDS)[number],
  readonly string[]
> = {
  TRUE: ["kind"],
  AND: ["kind", "conditions"],
  OR: ["kind", "conditions"],
  NOT: ["kind", "condition"],
  UNIT_STATE: ["kind", "unit", "field", "op", "value"],
  UNIT_HAS_MARKER: ["kind", "unit", "markerId", "countCondition"],
  HP_RATIO_COMPARISON: ["kind", "left", "op", "right", "evaluation"],
};

const SHIELD_DECAY_ALLOWED_KEYS = ["unit", "ratio", "owner"] as const;
const SHIELD_DECAY_UNITS = ["ACTION"] as const;

/**
 * `SHIELD_DECAY_OVER_TIME`（DMG-004、Issue #194、R-SHD-01）: `APPLY_SHIELD.decay`を
 * 検証して`ShieldDecayDefinition`へ写す。`unit`は`ACTION`だけを許可し、`ratio`は
 * 「付与時最大値に対する1行動あたりの減少割合」として`0 < ratio <= 1`へ制限する
 * （0は漸減しないことと区別できず、1超は最大値以上を1回で削るため意味を持たない）。
 * `owner`は`DurationTimeLimit.owner`と同じ値集合・同じ既定を共有する。
 */
function createShieldDecay(input: unknown, path: string): ShieldDecayDefinition {
  const raw = requireField(input as Record<string, unknown> | undefined, path);
  assertKnownKeys(raw, SHIELD_DECAY_ALLOWED_KEYS, path);
  const unit = requireField(raw["unit"] as string | undefined, `${path}.unit`);
  assertEnumValue(unit, SHIELD_DECAY_UNITS, `${path}.unit`);
  const ratio = requireField(raw["ratio"] as number | undefined, `${path}.ratio`);
  assertRange(ratio, `${path}.ratio`, { min: 0, max: 1 });
  if (ratio === 0) {
    throw new DomainValidationError(`${path}.ratio`, "must be greater than 0");
  }
  const owner = raw["owner"] as string | undefined;
  if (owner !== undefined) {
    assertEnumValue(owner, SHIELD_DECAY_OWNERS, `${path}.owner`);
  }
  return { unit, ratio, ...(owner !== undefined ? { owner } : {}) };
}

const MARKER_STACK_DECAY_ALLOWED_KEYS = ["unit", "amount", "owner", "linkedEffects"] as const;
const MARKER_STACK_DECAY_UNITS = ["ACTION"] as const;

/**
 * `MARKER_STACK_DECAY_OVER_TIME`（Issue #674）: `APPLY_MARKER.decay`を検証して
 * `MarkerStackDecayDefinition`へ写す。`createShieldDecay`と同じ構造だが、
 * `ratio`（付与時最大値に対する割合）ではなくraw原文どおりの整数個
 * （`amount`、1以上の整数）で1回あたりの減少量を表す。`owner`は
 * `ShieldDecayDefinition`と同じ値集合・同じ既定（`EFFECT_TARGET`）を共有する。
 *
 * `linkedEffects`（Issue #673レビュー対応）: `REMOVE_EFFECTS`の
 * `effectActionDefinitionIds`と同じID配列。参照先の実在チェックは1件だけでは
 * 完結しないため`effect-action-integrity.ts`（`DANGLING_REFERENCE`）が担う。
 */
function createMarkerStackDecay(input: unknown, path: string): MarkerStackDecayDefinition {
  const raw = requireField(input as Record<string, unknown> | undefined, path);
  assertKnownKeys(raw, MARKER_STACK_DECAY_ALLOWED_KEYS, path);
  const unit = requireField(raw["unit"] as string | undefined, `${path}.unit`);
  assertEnumValue(unit, MARKER_STACK_DECAY_UNITS, `${path}.unit`);
  const amount = requireField(raw["amount"] as number | undefined, `${path}.amount`);
  assertInteger(amount, `${path}.amount`, { min: 1 });
  const owner = raw["owner"] as string | undefined;
  if (owner !== undefined) {
    assertEnumValue(owner, SHIELD_DECAY_OWNERS, `${path}.owner`);
  }
  const linkedEffectIds = raw["linkedEffects"] as readonly string[] | undefined;
  let linkedEffects: readonly EffectActionDefinitionId[] | undefined;
  if (linkedEffectIds !== undefined) {
    assertNonEmptyArray(linkedEffectIds, `${path}.linkedEffects`);
    linkedEffects = linkedEffectIds.map((id, i) =>
      createEffectActionDefinitionId(id, `${path}.linkedEffects[${i}]`),
    );
  }
  return {
    unit,
    amount,
    ...(owner !== undefined ? { owner } : {}),
    ...(linkedEffects !== undefined ? { linkedEffects } : {}),
  };
}

/**
 * `DYNAMIC_DAMAGE_MOD_CONDITION`（DMG-002、Issue #192）: `APPLY_DAMAGE_MOD.condition`を
 * 検証して`DamageModConditionDefinition`へ写す。`ConditionDefinition`（EffectStep用）と
 * 語彙は近いが、参照できるユニットが「補正の保持者」と「そのヒットの相手」の2体だけに
 * 限られる点が異なる（`effect-action-payload.ts`の`DAMAGE_MOD_UNIT_REFERENCES`）。
 * `UNIT_STATE.field`も、ダメージ解決時点でCatalogの`unitDefinitions`を引けないため
 * `DAMAGE_MOD_STATE_FIELDS`（`UNIT_TYPE`/`ROLE`/`HAS_STATUS`を除く部分集合）へ絞る。
 */
function createDamageModCondition(
  input: Record<string, unknown>,
  path: string,
): DamageModConditionDefinition {
  const kind = requireField(input["kind"] as string | undefined, `${path}.kind`);
  assertEnumValue(kind, DAMAGE_MOD_CONDITION_KINDS, `${path}.kind`);
  assertKnownKeys(input, DAMAGE_MOD_CONDITION_ALLOWED_KEYS[kind], path);

  switch (kind) {
    case "TRUE":
      return { kind: "TRUE" };
    case "AND":
    case "OR": {
      const conditions = requireField(
        input["conditions"] as readonly Record<string, unknown>[] | undefined,
        `${path}.conditions`,
      );
      assertNonEmptyArray(conditions, `${path}.conditions`);
      return {
        kind,
        conditions: conditions.map((child, i) =>
          createDamageModCondition(child, `${path}.conditions[${i}]`),
        ),
      };
    }
    case "NOT":
      return {
        kind: "NOT",
        condition: createDamageModCondition(
          requireField(
            input["condition"] as Record<string, unknown> | undefined,
            `${path}.condition`,
          ),
          `${path}.condition`,
        ),
      };
    case "UNIT_STATE": {
      const unit = requireField(input["unit"] as string | undefined, `${path}.unit`);
      assertEnumValue(unit, DAMAGE_MOD_UNIT_REFERENCES, `${path}.unit`);
      const field = requireField(input["field"] as string | undefined, `${path}.field`);
      assertEnumValue(field, DAMAGE_MOD_STATE_FIELDS, `${path}.field`);
      const op = requireField(input["op"] as string | undefined, `${path}.op`);
      assertEnumValue(op, COMPARISON_OPERATORS, `${path}.op`);
      const value = requireField(input["value"] as JsonPrimitive | undefined, `${path}.value`);
      const expectedType = TARGET_STATE_FIELD_TYPES[field];
      if (typeof value !== expectedType) {
        throw new DomainValidationError(
          `${path}.value`,
          `must be of type ${expectedType} for field "${field}", got ${typeof value}`,
        );
      }
      return { kind: "UNIT_STATE", unit, field, op, value };
    }
    case "UNIT_HAS_MARKER": {
      const unit = requireField(input["unit"] as string | undefined, `${path}.unit`);
      assertEnumValue(unit, DAMAGE_MOD_UNIT_REFERENCES, `${path}.unit`);
      const markerId = createMarkerId(
        requireField(input["markerId"] as string | undefined, `${path}.markerId`),
        `${path}.markerId`,
      );
      const countCondition = input["countCondition"];
      return {
        kind: "UNIT_HAS_MARKER",
        unit,
        markerId,
        ...(countCondition !== undefined
          ? {
              countCondition: createMarkerCountCondition(
                countCondition as { readonly op?: unknown; readonly value?: unknown },
                `${path}.countCondition`,
              ),
            }
          : {}),
      };
    }
    case "HP_RATIO_COMPARISON": {
      const left = requireField(input["left"] as string | undefined, `${path}.left`);
      assertEnumValue(left, DAMAGE_MOD_UNIT_REFERENCES, `${path}.left`);
      const right = requireField(input["right"] as string | undefined, `${path}.right`);
      assertEnumValue(right, DAMAGE_MOD_UNIT_REFERENCES, `${path}.right`);
      const op = requireField(input["op"] as string | undefined, `${path}.op`);
      assertEnumValue(op, COMPARISON_OPERATORS, `${path}.op`);
      const evaluation = input["evaluation"] as string | undefined;
      if (evaluation !== undefined) {
        assertEnumValue(evaluation, HP_RATIO_COMPARISON_EVALUATIONS, `${path}.evaluation`);
      }
      return {
        kind: "HP_RATIO_COMPARISON",
        left,
        op,
        right,
        ...(evaluation !== undefined ? { evaluation } : {}),
      };
    }
  }
}

function createActionKinds(
  value: readonly string[] | undefined,
  path: string,
): readonly ActionKind[] {
  assertNonEmptyArray(value ?? [], path);
  for (const [i, kind] of (value ?? []).entries()) {
    assertEnumValue(kind, ACTION_KINDS, `${path}[${i}]`);
  }
  return (value ?? []) as readonly ActionKind[];
}

function requireStackingMode(payload: Record<string, unknown>, path: string): "STACKABLE" {
  const stacking = requireField(
    payload["stacking"] as { mode?: string } | undefined,
    `${path}.stacking`,
  );
  assertKnownKeys(stacking, STACKING_ALLOWED_KEYS, `${path}.stacking`);
  const mode = requireField(stacking.mode, `${path}.stacking.mode`);
  assertEnumValue(mode, STACKING_MODES, `${path}.stacking.mode`);
  return mode;
}

/**
 * R-SHD-04／R-DMG-04／R-ACT-04: `APPLY_SHIELD_DAMAGE_MOD`・`APPLY_DAMAGE_MOD`・
 * `APPLY_RESOURCE_GAIN_MOD`の`stacking`。合成（`composeShieldDamageMultiplier`／
 * `composeDamageModifiers`／`composeResourceGainRate`）がR-EFF-05の最強選択を通すため、
 * 重複なし（`NON_STACKABLE`）も受理する。重複上限（`max`）は持たない。
 */
function requireSelectableStacking(
  payload: Record<string, unknown>,
  path: string,
): StatModStackingMode {
  const stacking = requireField(
    payload["stacking"] as { mode?: string } | undefined,
    `${path}.stacking`,
  );
  assertKnownKeys(stacking, STACKING_ALLOWED_KEYS, `${path}.stacking`);
  const mode = requireField(stacking.mode, `${path}.stacking.mode`);
  assertEnumValue(mode, STAT_MOD_STACKING_MODES, `${path}.stacking.mode`);
  return mode;
}

/**
 * M7-012（Issue #266、R-EFF-05／`STACK_LIMIT_ON_STAT_MOD`）: `APPLY_STAT_MOD`の
 * `stacking`。`mode`は重複なし（`NON_STACKABLE`）も取り、`max`は重複上限
 * （省略・`null`で上限なし）を表す。`APPLY_MARKER.stack.max`と同じ検証
 * （1以上の整数、または`null`）に加え、重複なしとの併用を拒否する。
 */
function requireStatModStacking(
  payload: Record<string, unknown>,
  path: string,
): { readonly mode: StatModStackingMode; readonly max: number | null } {
  const stacking = requireField(
    payload["stacking"] as { mode?: string; max?: number | null } | undefined,
    `${path}.stacking`,
  );
  assertKnownKeys(stacking, STAT_MOD_STACKING_ALLOWED_KEYS, `${path}.stacking`);
  const mode = requireField(stacking.mode, `${path}.stacking.mode`);
  assertEnumValue(mode, STAT_MOD_STACKING_MODES, `${path}.stacking.mode`);
  if (stacking.max !== undefined) {
    assertNullableInteger(stacking.max, `${path}.stacking.max`, { min: 1 });
  }
  // 重複なしは何件保持しても効くのが1件だけなので、上限は意味を持たない。
  if (mode === "NON_STACKABLE" && stacking.max !== undefined && stacking.max !== null) {
    throw new DomainValidationError(
      `${path}.stacking.max`,
      "cannot be combined with NON_STACKABLE",
    );
  }
  return { mode, max: stacking.max ?? null };
}

function createAppliesTo(
  payload: Record<string, unknown>,
  path: string,
): { readonly actionKinds: readonly ActionKind[] } {
  const appliesTo = payload["appliesTo"] as { actionKinds?: readonly string[] } | undefined;
  const appliesToObj = requireField(appliesTo, `${path}.appliesTo`);
  assertKnownKeys(appliesToObj, APPLIES_TO_ACTION_KINDS_ALLOWED_KEYS, `${path}.appliesTo`);
  return {
    actionKinds: createActionKinds(appliesToObj.actionKinds, `${path}.appliesTo.actionKinds`),
  };
}

/**
 * `MODIFY_RESOURCE_CAPACITY.raiseCurrent`: 上限の増加分だけ現在値も増やす。
 * `HP`で現在値を増やすのは回復であり、回復量補正・回復契機（R-HEAL系）を
 * 迂回してしまうため受理しない。`SET`は増減の向きが付与時点の上限次第で決まり
 * 「増加分」を宣言として読めないため、`ADD`だけに限る。`false`は省略と同じ
 * 意味になり宣言の揺れを生むだけなので、`true`だけを受理する。
 */
function createRaiseCurrentField(
  value: unknown,
  resource: string,
  operation: string,
  path: string,
): { readonly raiseCurrent?: true } {
  if (value === undefined) {
    return {};
  }
  if (value !== true) {
    throw new DomainValidationError(`${path}.raiseCurrent`, "must be true when present");
  }
  if (resource === "HP") {
    throw new DomainValidationError(`${path}.raiseCurrent`, "cannot be used with resource HP");
  }
  if (operation !== "ADD") {
    throw new DomainValidationError(`${path}.raiseCurrent`, "requires operation ADD");
  }
  return { raiseCurrent: true };
}

export function createEffectActionDefinition(
  input: EffectActionDefinitionInput,
  path: string,
): EffectActionDefinition {
  const effectActionDefinitionId = createEffectActionDefinitionId(
    input.effectActionDefinitionId,
    `${path}.effectActionDefinitionId`,
  );
  assertEnumValue(input.kind, EFFECT_ACTION_KINDS, `${path}.kind`);

  const payloadPath = `${path}.payload`;
  const payload = input.payload;
  const shape = createPayload(input.kind, payload, payloadPath);
  assertConditionalConsumption(shape, payloadPath);
  assertTriggerSkillUseBinding(shape, payloadPath);
  assertAttractionDuration(shape, payloadPath);

  const tags = input.metadata?.tags ?? [];

  // Issue #519（R-STA-03／R-EFF-05）: 宣言が無い場合は field 自体を持たせない。
  // 省略時の鍵は`EffectActionDefinitionId`（`applied-effect.ts`の`effectKindKeyOf`）
  // であり、ここで既定値として焼き込むと「宣言された鍵」と「フォールバック」の
  // 区別が定義から失われ、Catalog検証ガードが定義IDごとの偽グループを見ることになる。
  const kindKey =
    input.kindKey !== undefined ? createEffectKindKey(input.kindKey, `${path}.kindKey`) : undefined;

  return deepFreeze({
    ...shape,
    effectActionDefinitionId,
    ...(kindKey !== undefined ? { kindKey } : {}),
    metadata: { tags },
  });
}

/**
 * R-EFF-07: `consumption.onlyWhenConditionMet`は、ヒットごとに成否が決まる補正の
 * `condition`を数える条件にする。条件を持つ`APPLY_DAMAGE_MOD`だけが宣言でき、
 * 消費する側（被ヒットの`INCOMING_HIT`は被ダメージ補正、与ヒットの`OUTGOING_HIT`は
 * 与ダメージ補正）と補正の向きが一致しなければならない — 向きが食い違うと、条件を
 * 評価する合成と消費するヒットが別の攻撃になる。閾値付き補正（R-DMG-07）は既に
 * 適用したヒットでだけ消費するため、併記すると二重に消費する。
 */
function assertConditionalConsumption(
  shape: { readonly kind: string; readonly payload: unknown },
  path: string,
): void {
  const payload = shape.payload as {
    readonly duration?: {
      readonly consumption?: { readonly kind: string; readonly onlyWhenConditionMet?: true };
    };
  };
  const consumption = payload.duration?.consumption;
  if (consumption?.onlyWhenConditionMet !== true) {
    return;
  }
  const fieldPath = `${path}.duration.consumption.onlyWhenConditionMet`;
  if (shape.kind !== "APPLY_DAMAGE_MOD") {
    throw new DomainValidationError(
      fieldPath,
      `is only supported by APPLY_DAMAGE_MOD, got ${shape.kind}`,
    );
  }
  const damageMod = shape.payload as {
    readonly direction: string;
    readonly condition?: unknown;
    readonly damageThreshold?: unknown;
  };
  if (damageMod.condition === undefined) {
    throw new DomainValidationError(fieldPath, "requires payload.condition");
  }
  if (damageMod.damageThreshold !== undefined) {
    throw new DomainValidationError(
      fieldPath,
      "cannot be combined with damageThreshold (it is already consumed only when applied)",
    );
  }
  const expectedKind = damageMod.direction === "INCOMING" ? "INCOMING_HIT" : "OUTGOING_HIT";
  if (consumption.kind !== expectedKind) {
    throw new DomainValidationError(
      fieldPath,
      `requires consumption.kind "${expectedKind}" for direction "${damageMod.direction}", got "${consumption.kind}"`,
    );
  }
}

/**
 * R-EFF-04: `timeLimit.countTriggerSkillUse`は、契機のスキル使用以外のヒットから効果を
 * 隠すことで「その攻撃だけ」を表す。隠す処理はダメージ補正の合成（R-DMG-04）と攻撃単位の
 * 消費（R-EFF-07）にしか無いため、他のkindへ宣言すると全てのヒットに効いてしまう。
 * 閾値付き補正（R-DMG-07）は合成の後に別経路で掛かるため、これも受理しない。
 */
function assertTriggerSkillUseBinding(
  shape: { readonly kind: string; readonly payload: unknown },
  path: string,
): void {
  const payload = shape.payload as {
    readonly duration?: {
      readonly timeLimit?: { readonly countTriggerSkillUse?: true };
      readonly consumption?: { readonly scope?: string };
    };
    readonly damageThreshold?: unknown;
  };
  if (payload.duration?.timeLimit?.countTriggerSkillUse !== true) {
    return;
  }
  const fieldPath = `${path}.duration.timeLimit.countTriggerSkillUse`;
  if (shape.kind !== "APPLY_DAMAGE_MOD") {
    throw new DomainValidationError(
      fieldPath,
      `is only supported by APPLY_DAMAGE_MOD, got ${shape.kind}`,
    );
  }
  if (payload.damageThreshold !== undefined) {
    throw new DomainValidationError(fieldPath, "cannot be combined with damageThreshold");
  }
  // 行動単位の消費は使い切った後も行動の完了まで効かせるため、同じスキル使用の別の攻撃
  // （R-EFF-07）にも効いてしまい、契機の攻撃だけに効かせる約束を破る。
  if (payload.duration.consumption?.scope === "ACTION") {
    throw new DomainValidationError(fieldPath, "cannot be combined with consumption.scope ACTION");
  }
}

/**
 * R-TGT-14: 誘引は引き付けたスキルの数だけで消えるため、`ATTRACTED_SKILL`の消費だけを持つ。
 * ほかの期間を併記すると、使い切ったスキルの解決中に連動効果を残す規則（R-EFF-07）より先に
 * 失効し得る。逆に`ATTRACTED_SKILL`はほかの効果では決して減らない。付け直しは残り回数だけを
 * 戻して新しいインスタンスを作らないため、付与したスキル使用に結びつく連動範囲も持てない。
 */
function assertAttractionDuration(
  shape: { readonly kind: string; readonly payload: unknown },
  path: string,
): void {
  const { status, duration, probability } = shape.payload as {
    readonly status?: string;
    readonly duration?: DurationDefinition;
    readonly probability?: number;
  };
  const isAttraction = shape.kind === "APPLY_STATUS" && status === "ATTRACTION";
  if (!isAttraction) {
    if (duration?.consumption?.kind === "ATTRACTED_SKILL") {
      throw new DomainValidationError(
        `${path}.duration.consumption.kind`,
        'ATTRACTED_SKILL is only supported by APPLY_STATUS status "ATTRACTION"',
      );
    }
    return;
  }
  if (duration?.consumption?.kind !== "ATTRACTED_SKILL") {
    throw new DomainValidationError(
      `${path}.duration.consumption`,
      'status "ATTRACTION" requires consumption kind "ATTRACTED_SKILL"',
    );
  }
  if (duration.timeLimit !== undefined || duration.expiration !== undefined) {
    throw new DomainValidationError(
      `${path}.duration`,
      'status "ATTRACTION" ends only by consumption, so timeLimit and expiration are not supported',
    );
  }
  if (
    duration.linkedEffectGroupScope === "SKILL_USE" ||
    duration.linkedEffectGroupScope === "SKILL_USE_ANY_HOLDER"
  ) {
    throw new DomainValidationError(
      `${path}.duration.linkedEffectGroupScope`,
      'status "ATTRACTION" is refreshed in place on reapply, so it cannot be linked per skill use',
    );
  }
  if (probability !== undefined) {
    throw new DomainValidationError(
      `${path}.probability`,
      'is not supported when status is "ATTRACTION"',
    );
  }
}

/** R-SKL-03: `DAMAGE.bonusHits`。`perStack`・`max`は正の整数（ヒット数そのものを数えるため）。 */
function createDamageBonusHits(input: unknown, path: string): DamageBonusHits | undefined {
  if (input === undefined) {
    return undefined;
  }
  const raw = input as Readonly<Record<string, unknown>>;
  assertKnownKeys(raw, DAMAGE_BONUS_HITS_ALLOWED_KEYS, path);
  const perStack = requireField(raw["perStack"] as number | undefined, `${path}.perStack`);
  assertInteger(perStack, `${path}.perStack`, { min: 1 });
  const max = requireField(raw["max"] as number | undefined, `${path}.max`);
  assertInteger(max, `${path}.max`, { min: 1 });
  return { ...createMarkerReference(raw, path), perStack, max };
}

/** R-SKL-03: `DAMAGE.selfMarkerHits`。`max`はヒット数そのものを数えるため正の整数。 */
function createDamageSelfMarkerHits(
  input: unknown,
  path: string,
): DamageSelfMarkerHits | undefined {
  if (input === undefined) {
    return undefined;
  }
  const raw = input as Record<string, unknown>;
  assertKnownKeys(raw, DAMAGE_SELF_MARKER_HITS_ALLOWED_KEYS, path);
  const max = requireField(raw["max"] as number | undefined, `${path}.max`);
  assertInteger(max, `${path}.max`, { min: 1 });
  const precedingEffects = createDamageGrantedEffects(
    raw["precedingEffects"],
    `${path}.precedingEffects`,
  );
  return {
    markerId: createMarkerId(
      requireField(raw["markerId"] as string | undefined, `${path}.markerId`),
      `${path}.markerId`,
    ),
    formula: createFormulaField(raw, "formula", path),
    max,
    ...(precedingEffects !== undefined ? { precedingEffects } : {}),
  };
}

/**
 * R-FUP-01: 追撃ヒット時に付与する効果。単一の`onHitEffect`（既存定義の書式）と
 * 複数の`onHitEffects`のどちらか一方を受け付け、定義順の配列へ正規化する。
 * 同じ定義の重複は二重付与になり宣言者の意図と黙ってずれるため拒否する。
 */
function createFollowUpOnHitEffects(
  payload: Readonly<Record<string, unknown>>,
  path: string,
): readonly { readonly effectActionDefinitionId: EffectActionDefinitionId }[] | undefined {
  const single = payload["onHitEffect"];
  const multiple = payload["onHitEffects"];
  if (single !== undefined && multiple !== undefined) {
    throw new DomainValidationError(
      path,
      'must declare only one of "onHitEffect" or "onHitEffects"',
    );
  }
  if (single === undefined && multiple === undefined) {
    return undefined;
  }
  const entries: readonly unknown[] =
    single !== undefined ? [single] : (multiple as readonly unknown[]);
  const entriesPath = single !== undefined ? `${path}.onHitEffect` : `${path}.onHitEffects`;
  if (single === undefined) {
    assertNonEmptyArray(entries, entriesPath);
  }
  const result = entries.map((entry, i) => {
    const entryPath = single !== undefined ? entriesPath : `${entriesPath}[${i}]`;
    const typed = entry as { effectActionDefinitionId?: string };
    assertKnownKeys(typed, FOLLOW_UP_ATTACK_ON_HIT_EFFECT_ALLOWED_KEYS, entryPath);
    return {
      effectActionDefinitionId: createEffectActionDefinitionId(
        requireField(typed.effectActionDefinitionId, `${entryPath}.effectActionDefinitionId`),
        `${entryPath}.effectActionDefinitionId`,
      ),
    };
  });
  if (new Set(result.map((entry) => entry.effectActionDefinitionId)).size !== result.length) {
    throw new DomainValidationError(entriesPath, "must not contain duplicates");
  }
  return result;
}

/**
 * DAMAGEが命中した対象へ付与する効果（R-DMG-05 #2aの`hitConfirmedEffects`、R-SKL-03の
 * `selfMarkerHits.precedingEffects`）。追撃の`onHitEffects`と同じ要素形を持ち、
 * 同じ定義の重複は二重付与になり宣言者の意図と黙ってずれるため拒否する。
 */
function createDamageGrantedEffects(
  raw: unknown,
  path: string,
): GrantedEffectReferences | undefined {
  if (raw === undefined) {
    return undefined;
  }
  assertNonEmptyArray(raw, path);
  const result = (raw as readonly unknown[]).map((entry, i) => {
    const typed = entry as { effectActionDefinitionId?: string };
    assertKnownKeys(typed, FOLLOW_UP_ATTACK_ON_HIT_EFFECT_ALLOWED_KEYS, `${path}[${i}]`);
    return {
      effectActionDefinitionId: createEffectActionDefinitionId(
        requireField(typed.effectActionDefinitionId, `${path}[${i}].effectActionDefinitionId`),
        `${path}[${i}].effectActionDefinitionId`,
      ),
    };
  });
  if (new Set(result.map((entry) => entry.effectActionDefinitionId)).size !== result.length) {
    throw new DomainValidationError(path, "must not contain duplicates");
  }
  return result;
}

function createPayload(
  kind: EffectActionKind,
  payload: Record<string, unknown>,
  path: string,
): EffectActionPayload {
  assertKnownKeys(payload, PAYLOAD_ALLOWED_KEYS[kind], path);
  switch (kind) {
    case "DAMAGE": {
      const damageType = requireField(
        payload["damageType"] as string | undefined,
        `${path}.damageType`,
      );
      assertEnumValue(damageType, DAMAGE_TYPES, `${path}.damageType`);
      const hitCount = (payload["hitCount"] as number | undefined) ?? 1;
      assertInteger(hitCount, `${path}.hitCount`, { min: 1 });
      const bonusHits = createDamageBonusHits(payload["bonusHits"], `${path}.bonusHits`);
      const selfMarkerHits = createDamageSelfMarkerHits(
        payload["selfMarkerHits"],
        `${path}.selfMarkerHits`,
      );
      const criticalRaw = payload["critical"] as { mode?: string } | undefined;
      if (criticalRaw !== undefined) {
        assertKnownKeys(criticalRaw, DAMAGE_CRITICAL_ALLOWED_KEYS, `${path}.critical`);
      }
      const criticalMode = criticalRaw?.mode ?? "NORMAL";
      assertEnumValue(criticalMode, CRITICAL_MODES, `${path}.critical.mode`);
      const formula = createFormulaField(payload, "formula", path);
      // R-CRT-04: HPから導かれる量を基礎ダメージにする`DAMAGE`は、会心判定の有無が
      // Formulaの形から導けない（`ACT_LAYLA_ENTREPRENEUR_PS2_DAMAGE_MAXHP`と
      // `ACT_LILY_HERO_AS1_DAMAGE_HPCOST`は同じ`MAX_HP_RATIO`/`SKILL_SOURCE`で結論が
      // 逆になる）。既定の`NORMAL`へ黙って倒すと、原文が「HP×N%分のダメージ」型の
      // 定義を追加したときに会心する側へ黙って倒れるため、明示を必須にする。
      const derivesFromHitPointRatio =
        referencesHitPointRatio(formula) ||
        (selfMarkerHits !== undefined && referencesHitPointRatio(selfMarkerHits.formula));
      if (criticalRaw?.mode === undefined && derivesFromHitPointRatio) {
        throw new DomainValidationError(
          `${path}.critical`,
          "is required when the damage formula derives from a hit point ratio (R-CRT-04) — declare mode PREVENTED for 「HP×N%分のダメージ」 or NORMAL for 「消費分HP×N%のダメージ」",
        );
      }
      const accuracyRaw = payload["accuracy"] as { mode?: string } | undefined;
      if (accuracyRaw !== undefined) {
        assertKnownKeys(accuracyRaw, DAMAGE_ACCURACY_ALLOWED_KEYS, `${path}.accuracy`);
      }
      const accuracyMode = accuracyRaw?.mode ?? "NORMAL";
      assertEnumValue(accuracyMode, ACCURACY_MODES, `${path}.accuracy.mode`);
      const piercingRaw = payload["piercing"] as
        | {
            defenseIgnoreRate?: number;
            shieldIgnoreRate?: number;
            damageReductionIgnoreRate?: number;
          }
        | undefined;
      if (piercingRaw !== undefined) {
        assertKnownKeys(piercingRaw, DAMAGE_PIERCING_ALLOWED_KEYS, `${path}.piercing`);
      }
      const piercing = piercingRaw ?? {};
      const defenseIgnoreRate = piercing.defenseIgnoreRate ?? 0;
      const shieldIgnoreRate = piercing.shieldIgnoreRate ?? 0;
      const damageReductionIgnoreRate = piercing.damageReductionIgnoreRate ?? 0;
      for (const [key, value] of Object.entries({
        defenseIgnoreRate,
        shieldIgnoreRate,
        damageReductionIgnoreRate,
      })) {
        assertFinite(value, `${path}.piercing.${key}`);
        if (value < 0 || value > 1) {
          throw new DomainValidationError(
            `${path}.piercing.${key}`,
            `must be within [0, 1], got ${value}`,
          );
        }
      }
      const damageModifiersRaw = payload["damageModifiers"];
      if (damageModifiersRaw !== undefined) {
        assertArray(damageModifiersRaw, `${path}.damageModifiers`);
      }
      const damageModifiersInput =
        (damageModifiersRaw as readonly FormulaDefinitionInput[] | undefined) ?? [];
      const damageCap =
        payload["damageCap"] === undefined
          ? undefined
          : createFormulaField(payload, "damageCap", path);
      // R-DMG-02: 上限が増減の後に掛かることを確かめたのは「HP×N%分のダメージ」型だけである。
      if (
        damageCap !== undefined &&
        !isHitPointShareDamage({ formula, critical: { mode: criticalMode } })
      ) {
        throw new DomainValidationError(
          `${path}.damageCap`,
          "is only supported when the damage formula derives from a hit point ratio and critical.mode is PREVENTED (R-DMG-02)",
        );
      }
      const linkRaw = payload["link"] as { enabled?: unknown } | undefined;
      if (linkRaw !== undefined) {
        assertKnownKeys(linkRaw, LINK_ALLOWED_KEYS, `${path}.link`);
      }
      let linkEnabled = false;
      if (linkRaw?.enabled !== undefined) {
        assertBoolean(linkRaw.enabled, `${path}.link.enabled`);
        linkEnabled = linkRaw.enabled;
      }
      const hitConfirmedEffects = createDamageGrantedEffects(
        payload["hitConfirmedEffects"],
        `${path}.hitConfirmedEffects`,
      );
      const continueRaw = payload["continueHitsAfterTargetDefeated"];
      if (continueRaw !== undefined) {
        assertBoolean(continueRaw, `${path}.continueHitsAfterTargetDefeated`);
      }
      // R-SKL-03: 上限を足すヒットにも掛けるか、撃破後の計算だけのヒットでもマーカーを消費するかを
      // 定めていないため、どちらかへ黙って倒さず併用を拒否する。
      if (selfMarkerHits !== undefined) {
        for (const [key, declared] of [
          ["damageCap", damageCap !== undefined],
          ["continueHitsAfterTargetDefeated", continueRaw === true],
        ] as const) {
          if (declared) {
            throw new DomainValidationError(
              `${path}.${key}`,
              "cannot be combined with selfMarkerHits (R-SKL-03)",
            );
          }
        }
      }
      return {
        kind: "DAMAGE",
        payload: {
          damageType,
          formula,
          hitCount,
          ...(bonusHits !== undefined ? { bonusHits } : {}),
          ...(selfMarkerHits !== undefined ? { selfMarkerHits } : {}),
          critical: { mode: criticalMode },
          accuracy: { mode: accuracyMode },
          piercing: { defenseIgnoreRate, shieldIgnoreRate, damageReductionIgnoreRate },
          damageModifiers: damageModifiersInput.map((f, i) =>
            createFormulaDefinition(f, `${path}.damageModifiers[${i}]`, undefined),
          ),
          ...(damageCap !== undefined ? { damageCap } : {}),
          link: { enabled: linkEnabled },
          ...(hitConfirmedEffects !== undefined ? { hitConfirmedEffects } : {}),
          ...(continueRaw === true ? { continueHitsAfterTargetDefeated: true as const } : {}),
        },
      };
    }
    case "HEAL": {
      const overheal = (payload["overheal"] as string | undefined) ?? "DISCARD";
      assertEnumValue(overheal, OVERHEAL_POLICIES, `${path}.overheal`);
      // HEAL_DISTRIBUTE（M7-005、Issue #184）: 省略時は既定の`NONE`（対象ごとに
      // Formula評価結果全量を回復する、本fieldが存在しなかった時点の動作）。
      const distribution = (payload["distribution"] as string | undefined) ?? "NONE";
      assertEnumValue(distribution, HEAL_DISTRIBUTION_POLICIES, `${path}.distribution`);
      return {
        kind: "HEAL",
        payload: {
          formula: createFormulaField(payload, "formula", path),
          overheal,
          distribution,
        },
      };
    }
    case "APPLY_CONTINUOUS_HEAL": {
      const timing = requireField(
        payload["timing"] as { eventType?: string; targetSelector?: string } | undefined,
        `${path}.timing`,
      );
      assertKnownKeys(timing, TIMING_ALLOWED_KEYS, `${path}.timing`);
      const eventType = requireField(timing.eventType, `${path}.timing.eventType`);
      const targetSelector = requireField(timing.targetSelector, `${path}.timing.targetSelector`);
      const evaluation = payload["evaluation"] as string | undefined;
      if (evaluation !== undefined) {
        assertEnumValue(evaluation, CONTINUOUS_HEAL_EVALUATIONS, `${path}.evaluation`);
      }
      return {
        kind: "APPLY_CONTINUOUS_HEAL",
        payload: {
          formula: createFormulaField(payload, "formula", path),
          timing: { eventType, targetSelector },
          ...(evaluation !== undefined ? { evaluation } : {}),
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_CONTINUOUS_DAMAGE": {
      // R-DOT-02〜04（DMG-008、Issue #189）: 固定継続ダメージ／炎上／毒は算出式も
      // 重複規則もシールド適用可否も異なるため、種別を必須fieldとして受け取る。
      const continuousDamageKind = requireField(
        payload["continuousDamageKind"] as string | undefined,
        `${path}.continuousDamageKind`,
      );
      assertEnumValue(
        continuousDamageKind,
        CONTINUOUS_DAMAGE_KINDS,
        `${path}.continuousDamageKind`,
      );
      const damageType = requireField(
        payload["damageType"] as string | undefined,
        `${path}.damageType`,
      );
      assertEnumValue(damageType, DAMAGE_TYPES, `${path}.damageType`);
      const timing = requireField(
        payload["timing"] as { eventType?: string; targetSelector?: string } | undefined,
        `${path}.timing`,
      );
      assertKnownKeys(timing, TIMING_ALLOWED_KEYS, `${path}.timing`);
      const eventType = requireField(timing.eventType, `${path}.timing.eventType`);
      const targetSelector = requireField(timing.targetSelector, `${path}.timing.targetSelector`);
      return {
        kind: "APPLY_CONTINUOUS_DAMAGE",
        payload: {
          continuousDamageKind,
          damageType,
          formula: createFormulaField(payload, "formula", path),
          timing: { eventType, targetSelector },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_STAT_MOD": {
      const stat = requireField(payload["stat"] as string | undefined, `${path}.stat`);
      assertEnumValue(stat, STAT_KINDS, `${path}.stat`);
      const valueType = requireField(
        payload["valueType"] as string | undefined,
        `${path}.valueType`,
      );
      assertEnumValue(valueType, STAT_VALUE_TYPES, `${path}.valueType`);
      // `stacking`は`formula`より先に検証する（`requireStackingMode`を呼んで
      // いた時点と同じ順序 — 不正な定義がどのフィールドのエラーを報告するかを
      // 変えないため）。
      const stacking = requireStatModStacking(payload, path);
      return {
        kind: "APPLY_STAT_MOD",
        payload: {
          stat,
          valueType,
          formula: createFormulaField(payload, "formula", path),
          stacking,
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_DAMAGE_MOD": {
      const direction = requireField(
        payload["direction"] as string | undefined,
        `${path}.direction`,
      );
      assertEnumValue(direction, DAMAGE_MOD_DIRECTIONS, `${path}.direction`);
      const damageTypeRaw = payload["damageType"] as string | null | undefined;
      let damageType: DamageType | null = null;
      if (damageTypeRaw !== undefined && damageTypeRaw !== null) {
        assertEnumValue(damageTypeRaw, DAMAGE_TYPES, `${path}.damageType`);
        damageType = damageTypeRaw;
      }
      const stackingMode = requireSelectableStacking(payload, path);
      const conditionInput = payload["condition"] as Record<string, unknown> | undefined;
      const damageThresholdRaw = payload["damageThreshold"] as
        | { op?: string; formula?: FormulaDefinitionInput }
        | undefined;
      // R-DMG-07: 判定素材の「確定した入射ダメージ」は被弾側のヒットにしか
      // 存在しないため、`OUTGOING`側の宣言はsilent no-opになる前に拒否する。
      if (damageThresholdRaw !== undefined && direction !== "INCOMING") {
        throw new DomainValidationError(
          `${path}.damageThreshold`,
          `is only meaningful for direction "INCOMING", got "${direction}"`,
        );
      }
      // R-DMG-07: 閾値付き補正は独立倍率として成立したものをすべて掛けるため、R-EFF-05の
      // 最強選択を通らない。重複なしを宣言しても1件に絞られない。
      if (damageThresholdRaw !== undefined && stackingMode === "NON_STACKABLE") {
        throw new DomainValidationError(
          `${path}.stacking.mode`,
          "NON_STACKABLE cannot be combined with damageThreshold",
        );
      }
      const guard = createDamageModGuardField(payload, direction, damageThresholdRaw, path);
      return {
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction,
          damageType,
          formula: createFormulaField(payload, "formula", path),
          ...(conditionInput !== undefined
            ? { condition: createDamageModCondition(conditionInput, `${path}.condition`) }
            : {}),
          ...(damageThresholdRaw !== undefined
            ? {
                damageThreshold: createDamageThresholdField(
                  damageThresholdRaw,
                  `${path}.damageThreshold`,
                ),
              }
            : {}),
          ...(guard ? { guard: true as const } : {}),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_PIERCING_MOD": {
      // `TEMP_PIERCING_GRANT`（DMG-003、Issue #196）: 3つの率は
      // `DamagePayload.piercing`と同じ意味・同じ定義域（R-DMG-03の[0, 1]）を持ち、
      // 省略時は0。`DAMAGE`側は`payload.piercing`というネストだが、こちらは
      // EffectAction自身が貫通付与そのものであるためpayload直下に置く。
      const stackingMode = requireStackingMode(payload, path);
      const rates = {
        defenseIgnoreRate: (payload["defenseIgnoreRate"] as number | undefined) ?? 0,
        shieldIgnoreRate: (payload["shieldIgnoreRate"] as number | undefined) ?? 0,
        damageReductionIgnoreRate:
          (payload["damageReductionIgnoreRate"] as number | undefined) ?? 0,
      };
      for (const [key, value] of Object.entries(rates)) {
        assertFinite(value, `${path}.${key}`);
        if (value < 0 || value > 1) {
          throw new DomainValidationError(`${path}.${key}`, `must be within [0, 1], got ${value}`);
        }
      }
      // 3つとも0の定義は何も無視しないno-opであり、付与しても実行時に一切
      // 観測できない（`CAP_PARTIAL_PIERCING`の silent partial implementation）。
      if (Object.values(rates).every((value) => value === 0)) {
        throw new DomainValidationError(
          path,
          "must ignore something: at least one of defenseIgnoreRate/shieldIgnoreRate/damageReductionIgnoreRate must be greater than 0",
        );
      }
      return {
        kind: "APPLY_PIERCING_MOD",
        payload: {
          ...rates,
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_HEALING_MOD": {
      const direction = requireField(
        payload["direction"] as string | undefined,
        `${path}.direction`,
      );
      assertEnumValue(direction, DAMAGE_MOD_DIRECTIONS, `${path}.direction`);
      const stackingMode = requireStackingMode(payload, path);
      return {
        kind: "APPLY_HEALING_MOD",
        payload: {
          direction,
          formula: createFormulaField(payload, "formula", path),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_HEALING_LINK": {
      // R-HEAL-04（M7-005-HEAL-LINK、Issue #229）: 転送先は既定を持たないため必須。
      // `transferTo`のkindごとの実装範囲（現時点は`SELF`のみ）はCatalog整合性検証
      // （`UNSUPPORTED_HEALING_LINK_TRANSFER_TARGET`）が担う — Factoryは
      // `APPLY_TARGET_REDIRECT`/`APPLY_COVER`と同じく形式検証だけを行う。
      const transferTo = requireField(
        payload["transferTo"] as TargetReferenceInput | undefined,
        `${path}.transferTo`,
      );
      return {
        kind: "APPLY_HEALING_LINK",
        payload: {
          transferTo: createTargetReference(transferTo, `${path}.transferTo`, undefined),
          transferRate: requireRate(
            payload["transferRate"] as number | undefined,
            `${path}.transferRate`,
          ),
          duration: createDurationField(payload, path),
        },
      };
    }
    case "MODIFY_RESOURCE": {
      const resource = requireField(payload["resource"] as string | undefined, `${path}.resource`);
      assertEnumValue(resource, RESOURCE_KINDS, `${path}.resource`);
      const operation = requireField(
        payload["operation"] as string | undefined,
        `${path}.operation`,
      );
      assertEnumValue(operation, RESOURCE_OPERATIONS, `${path}.operation`);
      const boundsInput = payload["bounds"] as
        | { min?: number; max?: number | "CURRENT_MAX" }
        | undefined;
      const result: {
        resource: ResourceKind;
        operation: ResourceModifyOperation;
        formula: FormulaDefinition;
        bounds?: { min: number; max: number | "CURRENT_MAX" };
      } = {
        resource,
        operation,
        formula: createFormulaField(payload, "formula", path),
      };
      if (boundsInput !== undefined) {
        assertKnownKeys(boundsInput, BOUNDS_ALLOWED_KEYS, `${path}.bounds`);
        const min = requireField(boundsInput.min, `${path}.bounds.min`);
        assertFinite(min, `${path}.bounds.min`);
        const max = requireField(boundsInput.max, `${path}.bounds.max`);
        if (max !== "CURRENT_MAX") {
          assertFinite(max, `${path}.bounds.max`);
        }
        result.bounds = { min, max };
      }
      return { kind: "MODIFY_RESOURCE", payload: result };
    }
    case "MODIFY_RESOURCE_CAPACITY": {
      const resource = requireField(payload["resource"] as string | undefined, `${path}.resource`);
      assertEnumValue(resource, RESOURCE_KINDS, `${path}.resource`);
      const operation = requireField(
        payload["operation"] as string | undefined,
        `${path}.operation`,
      );
      assertEnumValue(operation, RESOURCE_CAPACITY_OPERATIONS, `${path}.operation`);
      return {
        kind: "MODIFY_RESOURCE_CAPACITY",
        payload: {
          resource,
          operation,
          formula: createFormulaField(payload, "formula", path),
          duration: createDurationField(payload, path),
          ...createRaiseCurrentField(payload["raiseCurrent"], resource, operation, path),
        },
      };
    }
    case "APPLY_STATUS": {
      const status = requireField(payload["status"] as string | undefined, `${path}.status`);
      assertEnumValue(status, STATUS_KINDS, `${path}.status`);
      const result: {
        status: (typeof STATUS_KINDS)[number];
        duration: DurationDefinition;
        probability?: number;
        appliesTo?: { incomingActionKinds: readonly ActionKind[] };
        damageAmplificationOnBreak?: number;
        damageThreshold?: DamageThreshold;
        confusion?: ConfusionDefinition;
        damageToHeal?: DamageToHealDefinition;
      } = {
        status,
        duration: createDurationField(payload, path),
      };
      const probability = payload["probability"] as number | undefined;
      if (probability !== undefined) {
        assertFinite(probability, `${path}.probability`);
        if (probability < 0 || probability > 1) {
          throw new DomainValidationError(
            `${path}.probability`,
            `must be within [0, 1], got ${probability}`,
          );
        }
        result.probability = probability;
      }
      const appliesTo = payload["appliesTo"] as
        | { incomingActionKinds?: readonly string[] }
        | undefined;
      if (appliesTo !== undefined) {
        assertKnownKeys(
          appliesTo,
          APPLIES_TO_INCOMING_ACTION_KINDS_ALLOWED_KEYS,
          `${path}.appliesTo`,
        );
        result.appliesTo = {
          incomingActionKinds: createActionKinds(
            appliesTo.incomingActionKinds,
            `${path}.appliesTo.incomingActionKinds`,
          ),
        };
      }
      const damageAmplificationOnBreak = payload["damageAmplificationOnBreak"] as
        | number
        | undefined;
      if (damageAmplificationOnBreak !== undefined) {
        assertFinite(damageAmplificationOnBreak, `${path}.damageAmplificationOnBreak`);
        result.damageAmplificationOnBreak = damageAmplificationOnBreak;
      }
      const damageThresholdRaw = payload["damageThreshold"] as
        | { op?: string; formula?: FormulaDefinitionInput }
        | undefined;
      if (damageThresholdRaw !== undefined) {
        if (status !== "DAMAGE_IMMUNITY") {
          throw new DomainValidationError(
            `${path}.damageThreshold`,
            `is only meaningful when status is "DAMAGE_IMMUNITY", got "${status}"`,
          );
        }
        result.damageThreshold = createDamageThresholdField(
          damageThresholdRaw,
          `${path}.damageThreshold`,
        );
      }
      // R-CFS-02／R-DTH-01（DMG-009、Issue #193）: 混乱・幻惑の数値は、その状態
      // でしか意味を持たない。`damageThreshold`が`DAMAGE_IMMUNITY`以外を拒否する
      // のと同じ理由で、宣言先のstatusと1対1に固定する — 別のstatusへ書いても
      // 実行時に一切参照されず、silent no-opになるためである。逆に、対応する
      // statusで宣言を省略すると「混乱しているのにダメージが変わらない」近似へ
      // 退行するため、既定値でfallbackせず必須にする。
      const confusionRaw = payload["confusion"] as
        | { damageReductionRate?: number; lowAttackBaseDamageRate?: number }
        | undefined;
      if (confusionRaw !== undefined && status !== "CONFUSION") {
        throw new DomainValidationError(
          `${path}.confusion`,
          `is only meaningful when status is "CONFUSION", got "${status}"`,
        );
      }
      if (status === "CONFUSION") {
        const raw = requireField(confusionRaw, `${path}.confusion`);
        assertKnownKeys(raw, CONFUSION_ALLOWED_KEYS, `${path}.confusion`);
        result.confusion = {
          damageReductionRate: requireRate(
            raw.damageReductionRate,
            `${path}.confusion.damageReductionRate`,
          ),
          lowAttackBaseDamageRate: requireRate(
            raw.lowAttackBaseDamageRate,
            `${path}.confusion.lowAttackBaseDamageRate`,
          ),
        };
      }
      const damageToHealRaw = payload["damageToHeal"] as { healRate?: number } | undefined;
      if (damageToHealRaw !== undefined && status !== "DAMAGE_TO_HEAL") {
        throw new DomainValidationError(
          `${path}.damageToHeal`,
          `is only meaningful when status is "DAMAGE_TO_HEAL", got "${status}"`,
        );
      }
      if (status === "DAMAGE_TO_HEAL") {
        const raw = requireField(damageToHealRaw, `${path}.damageToHeal`);
        assertKnownKeys(raw, DAMAGE_TO_HEAL_ALLOWED_KEYS, `${path}.damageToHeal`);
        const healRate = requireField(raw.healRate, `${path}.damageToHeal.healRate`);
        assertFinite(healRate, `${path}.damageToHeal.healRate`);
        if (healRate < 0) {
          throw new DomainValidationError(
            `${path}.damageToHeal.healRate`,
            `must not be negative, got ${healRate}`,
          );
        }
        result.damageToHeal = { healRate };
      }
      return { kind: "APPLY_STATUS", payload: result };
    }
    case "APPLY_SHIELD": {
      // DMG-004（Issue #194、R-SHD-01）: `shieldType`省略時はタイプなしシールド
      // （`ApplyShieldPayload.shieldType`のコメント参照）。
      const shieldTypeRaw = payload["shieldType"] as string | undefined;
      if (shieldTypeRaw !== undefined) {
        assertEnumValue(shieldTypeRaw, DAMAGE_TYPES, `${path}.shieldType`);
      }
      return {
        kind: "APPLY_SHIELD",
        payload: {
          formula: createFormulaField(payload, "formula", path),
          duration: createDurationField(payload, path),
          ...(shieldTypeRaw !== undefined ? { shieldType: shieldTypeRaw } : {}),
          ...(payload["decay"] !== undefined
            ? { decay: createShieldDecay(payload["decay"], `${path}.decay`) }
            : {}),
        },
      };
    }
    case "REMOVE_EFFECTS": {
      const categories = payload["categories"] as readonly string[] | undefined;
      assertNonEmptyArray(categories ?? [], `${path}.categories`);
      for (const [i, category] of (categories ?? []).entries()) {
        assertEnumValue(category, EFFECT_IMMUNITY_CATEGORIES, `${path}.categories[${i}]`);
        // M7-001（Issue #181）: `MARKER`は`REMOVE_EFFECTS`（AppliedEffect
        // だけを走査する）では解除できず黙ってno-opになるため、Catalogロード時点で
        // 拒否する。Markerの解除は`REMOVE_MARKER`（`markerId`指定）を使う。
        if (category === "MARKER") {
          throw new DomainValidationError(
            `${path}.categories[${i}]`,
            'REMOVE_EFFECTS does not support the "MARKER" category — use REMOVE_MARKER (markerId) for marker removal',
          );
        }
        // M7-001A（Issue #242、`REMOVE_EFFECTS_CATEGORY_GAP`）: SHIELD/SUBUNITは
        // DMG-004（`CAP_SHIELD`）/DMG-005（`CAP_SUBUNIT`）が実行時状態
        // （`AppliedEffect.shield`/`AppliedEffect.subUnit`）を持つようになったため、
        // 他のカテゴリと同じく無条件で受理する（`effect-action-group-resolver.ts`の
        // REMOVE_EFFECTS branchが`effect-removal-service.ts`へそのまま渡す）。
      }
      const typedCategories = (categories ?? []) as readonly EffectImmunityCategory[];
      const result: {
        categories: readonly EffectImmunityCategory[];
        effectActionDefinitionIds?: readonly EffectActionDefinitionId[];
        maxRemovals?: number;
        damageModDirections?: readonly DamageModDirection[];
      } = { categories: typedCategories };
      // R-EFF-02: `damageModDirections`は`BUFF`/`DEBUFF`での一致だけを絞り込む。
      // どちらも含まない場合は黙って無視されるため拒否する（`EFFECT_IMMUNITY.statKinds`
      // と同じ扱い）。
      const damageModDirectionsRaw = payload["damageModDirections"] as
        | readonly string[]
        | undefined;
      if (damageModDirectionsRaw !== undefined) {
        if (!typedCategories.includes("BUFF") && !typedCategories.includes("DEBUFF")) {
          throw new DomainValidationError(
            `${path}.damageModDirections`,
            'must not be set when "categories" includes neither "BUFF" nor "DEBUFF" (it would otherwise be silently ignored)',
          );
        }
        assertNonEmptyArray(damageModDirectionsRaw, `${path}.damageModDirections`);
        for (const [i, direction] of damageModDirectionsRaw.entries()) {
          assertEnumValue(direction, DAMAGE_MOD_DIRECTIONS, `${path}.damageModDirections[${i}]`);
        }
        result.damageModDirections = damageModDirectionsRaw as readonly DamageModDirection[];
      }
      // M7-001（Issue #181、REMOVE_EFFECTS_COUNT_LIMIT）: 解除件数の上限。
      const maxRemovals = payload["maxRemovals"];
      if (maxRemovals !== undefined) {
        if (typeof maxRemovals !== "number") {
          throw new DomainValidationError(
            `${path}.maxRemovals`,
            `must be a positive integer, got ${typeof maxRemovals}`,
          );
        }
        assertInteger(maxRemovals, `${path}.maxRemovals`, { min: 1 });
        result.maxRemovals = maxRemovals;
      }
      if (typedCategories.includes("SPECIFIC_EFFECT")) {
        const ids = payload["effectActionDefinitionIds"] as readonly string[] | undefined;
        assertNonEmptyArray(ids ?? [], `${path}.effectActionDefinitionIds`);
        result.effectActionDefinitionIds = (ids ?? []).map((id, i) =>
          createEffectActionDefinitionId(id, `${path}.effectActionDefinitionIds[${i}]`),
        );
        return { kind: "REMOVE_EFFECTS", payload: result };
      }
      if (payload["effectActionDefinitionIds"] !== undefined) {
        throw new DomainValidationError(
          `${path}.effectActionDefinitionIds`,
          'must not be set when "categories" does not include "SPECIFIC_EFFECT" (it would otherwise be silently ignored)',
        );
      }
      return { kind: "REMOVE_EFFECTS", payload: result };
    }
    case "EFFECT_IMMUNITY": {
      const categories = payload["categories"] as readonly string[] | undefined;
      assertNonEmptyArray(categories ?? [], `${path}.categories`);
      for (const [i, category] of (categories ?? []).entries()) {
        assertEnumValue(category, EFFECT_IMMUNITY_CATEGORIES, `${path}.categories[${i}]`);
      }
      const typedCategories = (categories ?? []) as readonly EffectImmunityCategory[];
      const maxBlocksRaw = payload["maxBlocks"];
      if (maxBlocksRaw === undefined) {
        throw new DomainValidationError(`${path}.maxBlocks`, "is required");
      }
      assertNullableInteger(maxBlocksRaw, `${path}.maxBlocks`, { min: 1 });
      const result: {
        categories: readonly EffectImmunityCategory[];
        effectActionDefinitionIds?: readonly EffectActionDefinitionId[];
        statusKinds?: readonly (typeof STATUS_KINDS)[number][];
        statKinds?: readonly StatKind[];
        polarity?: (typeof DAMAGE_LINK_POLARITIES)[number];
        duration: DurationDefinition;
        maxBlocks: number | null;
      } = {
        categories: typedCategories,
        duration: createDurationField(payload, path),
        maxBlocks: maxBlocksRaw,
      };
      // M7-001B（Issue #243、`EFFECT_IMMUNITY_STATUS_GRANULARITY`、R-EFF-03）:
      // `statusKinds`は`categories`が`STATUS`を含む場合だけ意味を持つ。
      // `effectActionDefinitionIds`（SPECIFIC_EFFECT専用）と同じ理由で、
      // 無関係な場合に指定すると黙って無視されてしまうため拒否する。
      // 値は`STATUS_KINDS`全体ではなく`STATUS_AILMENT_KINDS`
      // （気絶・凍結・暗闇）へ限定する — `effect-category-classifier.ts`が実行時に
      // `STATUS`カテゴリへ分類するのはこの部分集合だけで、`STEALTH`等を指定すると
      // 実行時のカテゴリ一致に一切到達せず免疫が黙って無効になる。
      const statusKindsRaw = payload["statusKinds"] as readonly string[] | undefined;
      if (statusKindsRaw !== undefined) {
        if (!typedCategories.includes("STATUS")) {
          throw new DomainValidationError(
            `${path}.statusKinds`,
            'must not be set when "categories" does not include "STATUS" (it would otherwise be silently ignored)',
          );
        }
        assertNonEmptyArray(statusKindsRaw, `${path}.statusKinds`);
        for (const [i, statusKind] of statusKindsRaw.entries()) {
          assertEnumValue(statusKind, STATUS_AILMENT_KINDS, `${path}.statusKinds[${i}]`);
        }
        result.statusKinds = statusKindsRaw as readonly (typeof STATUS_KINDS)[number][];
      }
      // R-EFF-03: `statKinds`は`BUFF`/`DEBUFF`での一致だけを絞り込む。どちらも
      // 含まない場合は`statusKinds`と同じ理由（黙って無視される）で拒否する。
      const statKindsRaw = payload["statKinds"] as readonly string[] | undefined;
      if (statKindsRaw !== undefined) {
        if (!typedCategories.includes("BUFF") && !typedCategories.includes("DEBUFF")) {
          throw new DomainValidationError(
            `${path}.statKinds`,
            'must not be set when "categories" includes neither "BUFF" nor "DEBUFF" (it would otherwise be silently ignored)',
          );
        }
        assertNonEmptyArray(statKindsRaw, `${path}.statKinds`);
        for (const [i, stat] of statKindsRaw.entries()) {
          assertEnumValue(stat, STAT_KINDS, `${path}.statKinds[${i}]`);
        }
        result.statKinds = statKindsRaw as readonly StatKind[];
      }
      const polarityRaw = payload["polarity"] as string | undefined;
      if (polarityRaw !== undefined) {
        assertEnumValue(polarityRaw, DAMAGE_LINK_POLARITIES, `${path}.polarity`);
        result.polarity = polarityRaw;
      }
      if (typedCategories.includes("SPECIFIC_EFFECT")) {
        const ids = payload["effectActionDefinitionIds"] as readonly string[] | undefined;
        assertNonEmptyArray(ids ?? [], `${path}.effectActionDefinitionIds`);
        result.effectActionDefinitionIds = (ids ?? []).map((id, i) =>
          createEffectActionDefinitionId(id, `${path}.effectActionDefinitionIds[${i}]`),
        );
      }
      return { kind: "EFFECT_IMMUNITY", payload: result };
    }
    case "APPLY_MARKER": {
      const markerId = createMarkerId(
        requireField(payload["markerId"] as string | undefined, `${path}.markerId`),
        `${path}.markerId`,
      );
      const stackInput = requireField(
        payload["stack"] as { policy?: string; max?: number | null } | undefined,
        `${path}.stack`,
      );
      assertKnownKeys(stackInput, STACK_ALLOWED_KEYS, `${path}.stack`);
      const policy = requireField(stackInput.policy, `${path}.stack.policy`);
      assertEnumValue(policy, MARKER_STACK_POLICIES, `${path}.stack.policy`);
      if (stackInput.max !== undefined) {
        assertNullableInteger(stackInput.max, `${path}.stack.max`, { min: 1 });
      }
      return {
        kind: "APPLY_MARKER",
        payload: {
          markerId,
          stack: { policy, max: stackInput.max ?? null },
          duration: createDurationField(payload, path),
          ...(payload["decay"] !== undefined
            ? { decay: createMarkerStackDecay(payload["decay"], `${path}.decay`) }
            : {}),
        },
      };
    }
    case "REMOVE_MARKER": {
      const markerId = createMarkerId(
        requireField(payload["markerId"] as string | undefined, `${path}.markerId`),
        `${path}.markerId`,
      );
      // M7-001（Issue #181、REMOVE_EFFECTS_COUNT_LIMIT）: 解除スタック数の上限。
      const count = payload["count"];
      if (count !== undefined) {
        if (typeof count !== "number") {
          throw new DomainValidationError(
            `${path}.count`,
            `must be a positive integer, got ${typeof count}`,
          );
        }
        assertInteger(count, `${path}.count`, { min: 1 });
        return { kind: "REMOVE_MARKER", payload: { markerId, count } };
      }
      return { kind: "REMOVE_MARKER", payload: { markerId } };
    }
    case "APPLY_DEATH_SURVIVAL": {
      const trigger = requireField(
        payload["trigger"] as { lethalDamageOnly?: boolean } | undefined,
        `${path}.trigger`,
      );
      assertKnownKeys(trigger, TRIGGER_LETHAL_ALLOWED_KEYS, `${path}.trigger`);
      const lethalDamageOnly = requireField(
        trigger.lethalDamageOnly,
        `${path}.trigger.lethalDamageOnly`,
      );
      assertBoolean(lethalDamageOnly, `${path}.trigger.lethalDamageOnly`);
      const healAfterSurvivalInput = payload["healAfterSurvival"] as
        | FormulaDefinitionInput
        | null
        | undefined;
      const healTiming = createDeathSurvivalHealTiming(
        payload["healTiming"] as string | undefined,
        healAfterSurvivalInput === undefined || healAfterSurvivalInput === null,
        `${path}.healTiming`,
      );
      return {
        kind: "APPLY_DEATH_SURVIVAL",
        payload: {
          trigger: { lethalDamageOnly },
          survivalHp: createFormulaField(payload, "survivalHp", path),
          healAfterSurvival:
            healAfterSurvivalInput === undefined || healAfterSurvivalInput === null
              ? null
              : createFormulaDefinition(
                  healAfterSurvivalInput,
                  `${path}.healAfterSurvival`,
                  undefined,
                ),
          healTiming,
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_TARGET_REDIRECT": {
      const redirectTo = requireField(
        payload["redirectTo"] as TargetReferenceInput | undefined,
        `${path}.redirectTo`,
      );
      return {
        kind: "APPLY_TARGET_REDIRECT",
        payload: {
          redirectTo: createTargetReference(redirectTo, `${path}.redirectTo`, undefined),
          appliesTo: createAppliesTo(payload, path),
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_COVER": {
      const coverer = requireField(
        payload["coverer"] as TargetReferenceInput | undefined,
        `${path}.coverer`,
      );
      return {
        kind: "APPLY_COVER",
        payload: {
          coverer: createTargetReference(coverer, `${path}.coverer`, undefined),
          damageShareRate: requireRate(
            payload["damageShareRate"] as number | undefined,
            `${path}.damageShareRate`,
          ),
          guardRate: requireRate(payload["guardRate"] as number | undefined, `${path}.guardRate`),
          appliesTo: createAppliesTo(payload, path),
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_REFLECT": {
      const reflectTo = requireField(
        payload["reflectTo"] as TargetReferenceInput | undefined,
        `${path}.reflectTo`,
      );
      const timing = requireField(payload["timing"] as string | undefined, `${path}.timing`);
      assertEnumValue(timing, REFLECT_TIMINGS, `${path}.timing`);
      const allowRecursiveReflectRaw = payload["allowRecursiveReflect"];
      let allowRecursiveReflect = false;
      if (allowRecursiveReflectRaw !== undefined) {
        assertBoolean(allowRecursiveReflectRaw, `${path}.allowRecursiveReflect`);
        allowRecursiveReflect = allowRecursiveReflectRaw;
      }
      return {
        kind: "APPLY_REFLECT",
        payload: {
          reflectTo: createTargetReference(reflectTo, `${path}.reflectTo`, undefined),
          formula: createFormulaField(payload, "formula", path),
          timing,
          allowRecursiveReflect,
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_DAMAGE_LINK": {
      // R-LNK-01〜03（DMG-007、Issue #187）: リンク先も割合も既定を持たないため必須。
      // `linkTo`のkindごとの実装範囲（`SELF`/`BINDING`）はCatalog整合性検証
      // （`UNSUPPORTED_DAMAGE_LINK_TARGET`）が担う — Factoryは`APPLY_HEALING_LINK`と
      // 同じく形式検証だけを行う。`EffectActionDefinition`は自分を使う
      // EffectSequenceのTargetBinding集合を知らないため、`BINDING`が実在する
      // bindingを指すかは`DAMAGE_LINK_UNBOUNDED_BINDING`（`catalog-integrity.ts`、
      // `ACTIVATION_CONDITION_UNBOUNDED_REFERENCE`と同じ扱い）がSkill側から検証する。
      const linkTo = requireField(
        payload["linkTo"] as TargetReferenceInput | undefined,
        `${path}.linkTo`,
      );
      // `polarity`も既定を持たない必須fieldである（同じkindが
      // 味方向け・敵向けの両方で使われるため、符号からもkindからも導けない）。
      const polarity = requireField(payload["polarity"] as string | undefined, `${path}.polarity`);
      assertEnumValue(polarity, DAMAGE_LINK_POLARITIES, `${path}.polarity`);
      return {
        kind: "APPLY_DAMAGE_LINK",
        payload: {
          linkTo: createTargetReference(linkTo, `${path}.linkTo`, undefined),
          linkRate: requireRate(payload["linkRate"] as number | undefined, `${path}.linkRate`),
          polarity,
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_SUBUNIT": {
      const durability = requireField(
        payload["durability"] as { formula?: FormulaDefinitionInput } | undefined,
        `${path}.durability`,
      );
      const additionalDamage = requireField(
        payload["additionalDamage"] as
          | {
              formula?: FormulaDefinitionInput;
              damageType?: string;
              debuff?: { effectActionDefinitionId?: string };
            }
          | undefined,
        `${path}.additionalDamage`,
      );
      assertKnownKeys(durability, SUBUNIT_FORMULA_HOLDER_ALLOWED_KEYS, `${path}.durability`);
      assertKnownKeys(
        additionalDamage,
        SUBUNIT_ADDITIONAL_DAMAGE_ALLOWED_KEYS,
        `${path}.additionalDamage`,
      );
      const durabilityFormula = requireField(durability.formula, `${path}.durability.formula`);
      const additionalDamageFormula = requireField(
        additionalDamage.formula,
        `${path}.additionalDamage.formula`,
      );
      // R-SUB-02（DMG-005、Issue #190）: 省略時は契機になった攻撃のダメージタイプを
      // 引き継ぐ（`ApplySubunitPayload.additionalDamage.damageType`のコメント参照）。
      const additionalDamageType = additionalDamage.damageType;
      if (additionalDamageType !== undefined) {
        assertEnumValue(additionalDamageType, DAMAGE_TYPES, `${path}.additionalDamage.damageType`);
      }
      const debuff = additionalDamage.debuff;
      if (debuff !== undefined) {
        assertKnownKeys(
          debuff,
          SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF_ALLOWED_KEYS,
          `${path}.additionalDamage.debuff`,
        );
      }
      return {
        kind: "APPLY_SUBUNIT",
        payload: {
          durability: {
            formula: createFormulaDefinition(
              durabilityFormula,
              `${path}.durability.formula`,
              undefined,
            ),
          },
          additionalDamage: {
            formula: createFormulaDefinition(
              additionalDamageFormula,
              `${path}.additionalDamage.formula`,
              undefined,
            ),
            ...(additionalDamageType !== undefined ? { damageType: additionalDamageType } : {}),
            ...(debuff !== undefined
              ? {
                  debuff: {
                    effectActionDefinitionId: createEffectActionDefinitionId(
                      requireField(
                        debuff.effectActionDefinitionId,
                        `${path}.additionalDamage.debuff.effectActionDefinitionId`,
                      ),
                      `${path}.additionalDamage.debuff.effectActionDefinitionId`,
                    ),
                  },
                }
              : {}),
          },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "COOLDOWN_MANIPULATION": {
      const targetSkillDefinitionId = createSkillDefinitionId(
        requireField(
          payload["targetSkillDefinitionId"] as string | undefined,
          `${path}.targetSkillDefinitionId`,
        ),
        `${path}.targetSkillDefinitionId`,
      );
      const operation = requireField(
        payload["operation"] as string | undefined,
        `${path}.operation`,
      );
      assertEnumValue(operation, COOLDOWN_MANIPULATION_OPERATIONS, `${path}.operation`);
      if (operation === "REDUCE") {
        const amount = requireField(payload["amount"] as number | undefined, `${path}.amount`);
        assertInteger(amount, `${path}.amount`, { min: 1 });
        return {
          kind: "COOLDOWN_MANIPULATION",
          payload: {
            targetSkillDefinitionId,
            operation,
            amount,
          },
        };
      }
      return {
        kind: "COOLDOWN_MANIPULATION",
        payload: {
          targetSkillDefinitionId,
          operation,
        },
      };
    }
    case "APPLY_ATTACK_DAMAGE_BONUS": {
      return {
        kind: "APPLY_ATTACK_DAMAGE_BONUS",
        payload: {
          formula: createFormulaField(payload, "formula", path),
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_FOLLOW_UP_ATTACK": {
      const damage = requireField(
        payload["damage"] as { damageType?: string; formula?: FormulaDefinitionInput } | undefined,
        `${path}.damage`,
      );
      assertKnownKeys(damage, FOLLOW_UP_ATTACK_DAMAGE_ALLOWED_KEYS, `${path}.damage`);
      const damageType = requireField(damage.damageType, `${path}.damage.damageType`);
      assertEnumValue(damageType, DAMAGE_TYPES, `${path}.damage.damageType`);
      const damageFormula = requireField(damage.formula, `${path}.damage.formula`);
      const onHitEffects = createFollowUpOnHitEffects(payload, path);
      const duration = createDurationField(payload, path);
      // R-FUP-01: 「相乗りする攻撃」と「このバフを消費する攻撃」を同一に保つため、
      // 消費条件のない期間表現（時間制限のみ・他kindの消費）は構造ごと拒否する。
      if (duration.consumption?.kind !== "NEXT_OUTGOING_ATTACK") {
        throw new DomainValidationError(
          `${path}.duration.consumption`,
          `APPLY_FOLLOW_UP_ATTACK requires consumption kind "NEXT_OUTGOING_ATTACK" (the follow-up rides exactly the attacks that consume this effect), got ${JSON.stringify(duration.consumption?.kind)}`,
        );
      }
      return {
        kind: "APPLY_FOLLOW_UP_ATTACK",
        payload: {
          damage: {
            damageType,
            formula: createFormulaDefinition(damageFormula, `${path}.damage.formula`, undefined),
          },
          ...(onHitEffects !== undefined ? { onHitEffects } : {}),
          duration,
        },
      };
    }
    case "APPLY_RESOURCE_GAIN_MOD": {
      // Issue #185: 合成経路（`composeResourceGainRate`）は
      // EXゲージ増加だけを対象にするため、共有の`RESOURCE_KINDS`（AP/PP/EX_GAUGE/
      // HP）ではなく`EX_GAUGE`単一値へ絞る — AP/PP/HP指定は検証を通過しても
      // 何の獲得経路にも作用しない「無効な定義」になってしまうため。
      const resource = requireField(payload["resource"] as string | undefined, `${path}.resource`);
      assertEnumValue(resource, RESOURCE_GAIN_MOD_RESOURCE_KINDS, `${path}.resource`);
      const stackingMode = requireSelectableStacking(payload, path);
      const gainSources = createResourceGainSources(payload["gainSources"], `${path}.gainSources`);
      return {
        kind: "APPLY_RESOURCE_GAIN_MOD",
        payload: {
          resource,
          ...(gainSources === undefined ? {} : { gainSources }),
          rateDelta: createFormulaField(payload, "rateDelta", path),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_SKILL_POWER_MOD": {
      const stackingMode = requireStackingMode(payload, path);
      return {
        kind: "APPLY_SKILL_POWER_MOD",
        payload: {
          rateDelta: createFormulaField(payload, "rateDelta", path),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_SHIELD_DAMAGE_MOD": {
      const stackingMode = requireSelectableStacking(payload, path);
      return {
        kind: "APPLY_SHIELD_DAMAGE_MOD",
        payload: {
          formula: createFormulaField(payload, "formula", path),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
    case "APPLY_SKILL_POWER_BONUS": {
      const stackingMode = requireStackingMode(payload, path);
      return {
        kind: "APPLY_SKILL_POWER_BONUS",
        payload: {
          powerDelta: createFormulaField(payload, "powerDelta", path),
          stacking: { mode: stackingMode },
          duration: createDurationField(payload, path),
        },
      };
    }
  }
}

/**
 * `APPLY_RESOURCE_GAIN_MOD.gainSources`。省略は全経路を意味するため、空配列（どの経路にも
 * 掛からない＝受理されるが何もしない定義）と重複は拒否する。
 */
function createResourceGainSources(
  raw: unknown,
  path: string,
): readonly ResourceGainSource[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  assertArray(raw, path);
  const values = raw;
  assertNonEmptyArray(values, path);
  for (const [i, value] of values.entries()) {
    assertEnumValue(value as string, RESOURCE_GAIN_SOURCES, `${path}[${i}]`);
  }
  if (new Set(values).size !== values.length) {
    throw new DomainValidationError(path, "gainSources must not contain duplicates");
  }
  return values as readonly ResourceGainSource[];
}
