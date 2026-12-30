import { createMarkerReference, type MarkerReference } from "./marker-reference.js";
import { createMarkerCountCondition, type MarkerCountCondition } from "./marker-count-condition.js";
import {
  NUMERIC_COMPARISON_OPERATORS,
  type NumericComparisonOperator,
} from "./numeric-comparison.js";
import {
  CONTINUOUS_DAMAGE_KINDS,
  STAT_KINDS,
  STATUS_AILMENT_CONTINUOUS_DAMAGE_KINDS,
} from "./catalog-enums.js";
import type {
  ComparisonOperator,
  ContinuousDamageKind,
  EffectImmunityCategory,
  Side,
  StatKind,
} from "./catalog-enums.js";
import {
  createEffectActionDefinitionId,
  createMemoryDefinitionId,
  createRuntimeCounterId,
  type EffectActionDefinitionId,
  type MemoryDefinitionId,
  type RuntimeCounterId,
} from "./catalog-ids.js";
import {
  createTargetReference,
  targetReferenceEquals,
  type TargetBindingScope,
  type TargetReference,
  type TargetReferenceInput,
} from "./references.js";
import {
  createTargetSelectorDefinition,
  type TargetSelectorDefinition,
  type TargetSelectorDefinitionInput,
} from "./target-selector-definition.js";
import {
  createEventUnitRole,
  type EventUnitReference,
  type EventUnitRole,
} from "./event-unit-role.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertBoolean,
  assertEnumValue,
  assertFinite,
  assertInteger,
  assertKnownKeys,
  assertNonEmptyArray,
} from "../../shared/validate.js";

export type JsonPrimitive = string | number | boolean;

export const COMPARISON_OPERATORS = [
  "GT",
  "GTE",
  "LT",
  "LTE",
  "EQ",
  "NEQ",
  "IN",
  "CONTAINS",
] as const;

const TARGET_STATE_FIELDS = [
  "IS_ALIVE",
  "IS_DEFEATED",
  "HP_RATIO",
  "ATTRIBUTE",
  "UNIT_TYPE",
  "ROLE",
  "SIDE",
  "POSITION_ROW",
  "POSITION_COLUMN",
  "HAS_STATUS",
  "RESOURCE_AP",
  "RESOURCE_PP",
  "RESOURCE_EX_GAUGE",
] as const;
/** `field: SIDE`の値。条件を評価するユニット（使用者・PS所有者）から見た相対陣営。 */
const TARGET_STATE_SIDES = ["ALLY", "ENEMY"] as const;
export type TargetStateField = (typeof TARGET_STATE_FIELDS)[number];

/**
 * `TARGET_STATE.field`ごとの`value`の型。`APPLY_DAMAGE_MOD.condition`の
 * `UNIT_STATE`（DMG-002、Issue #192）も同じ語彙・同じ型検査を使うため公開する。
 */
export const TARGET_STATE_FIELD_TYPES: Record<TargetStateField, "boolean" | "number" | "string"> = {
  IS_ALIVE: "boolean",
  IS_DEFEATED: "boolean",
  HP_RATIO: "number",
  ATTRIBUTE: "string",
  UNIT_TYPE: "string",
  ROLE: "string",
  SIDE: "string",
  POSITION_ROW: "string",
  POSITION_COLUMN: "string",
  HAS_STATUS: "string",
  RESOURCE_AP: "number",
  RESOURCE_PP: "number",
  RESOURCE_EX_GAUGE: "number",
};

export const CONDITION_KINDS = [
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
export type ConditionKind = (typeof CONDITION_KINDS)[number];

/** `TRIGGER_SKILL_USE_DAMAGE.field`: PS所有者が与えた合計か受けた合計か。 */
export const TRIGGER_SKILL_USE_DAMAGE_FIELDS = ["DEALT", "RECEIVED"] as const;
export type TriggerSkillUseDamageField = (typeof TRIGGER_SKILL_USE_DAMAGE_FIELDS)[number];

/**
 * M7-001E（Issue #248、`TARGET_STATE_QUERY_BUFF_DEBUFF`）: `TARGET_HAS_EFFECT.categories`
 * に指定できる分類軸。`EffectImmunityCategory`（`REMOVE_EFFECTS`/`EFFECT_IMMUNITY`と
 * 共有する軸、R-EFF-02/03）のうち`MARKER`と`SPECIFIC_EFFECT`を除く。
 *
 * - `MARKER`: `MarkerState`は`AppliedEffect`ではなく、照会は`TARGET_HAS_MARKER`が担う
 * - `SPECIFIC_EFFECT`: 分類軸ではなく`effectActionDefinitionId`の直接一致であり、
 *   「対象が特定の効果を持つか」を表す条件は現行productionに存在しない
 *
 * どちらも受理すると「schemaは通るが実行時に一切一致しない」定義を作れてしまうため、
 * Catalogロード時点で拒否する。
 */
export const TARGET_HAS_EFFECT_CATEGORIES = [
  "BUFF",
  "DEBUFF",
  "STATUS",
  "DAMAGE_MOD",
  "SHIELD",
  "SUBUNIT",
] as const satisfies readonly EffectImmunityCategory[];
export type TargetHasEffectCategory = (typeof TARGET_HAS_EFFECT_CATEGORIES)[number];

/**
 * `continuousDamageKinds`（`APPLY_CONTINUOUS_DAMAGE`は`DEBUFF`、うち炎上・毒は
 * `STATUS`も持つ）／`statKinds`（`APPLY_STAT_MOD`は符号で`BUFF`/`DEBUFF`）は、
 * `categories`がその分類を含んでいなければ実行時に一切一致しない。
 * `EFFECT_IMMUNITY.statusKinds`（M7-001B、Issue #243）と同じ理由で、そうした
 * 「黙って効かない定義」をロード時に拒否する。
 *
 * RES-004-STATUS-CONDITION（Issue #224）: 炎上・毒が`STATUS`にも分類されるように
 * なった（`effect-category-classifier.ts`）ため、「状態異常のうち毒だけ」という
 * 照会は到達可能になった。
 *
 * ただし判定はフィールド単位ではなく**値ごと**に行う。
 * `APPLY_CONTINUOUS_DAMAGE`が`STATUS`になるのは炎上・毒だけで、`FIXED`（固定継続
 * ダメージ）は名前付きの状態異常ではないため`DEBUFF`にしか分類されない（R-STS-01）。
 * 「`categories`が`STATUS`を含んでいればフィールドごと許可」にすると、実行時に
 * 絶対一致しない`categories: ["STATUS"]` + `continuousDamageKinds: ["FIXED"]`が
 * 通ってしまい、このファイル自身の契約に反する。どの種別が状態異常かは
 * `STATUS_AILMENT_CONTINUOUS_DAMAGE_KINDS`（`catalog-enums.ts`、
 * `effect-category-classifier.ts`と共有する唯一の正本）から導く。
 */
function reachableCategoriesOf(
  field: "continuousDamageKinds" | "statKinds",
  value: string,
): readonly TargetHasEffectCategory[] {
  if (field === "statKinds") {
    // `APPLY_STAT_MOD`は符号で`BUFF`/`DEBUFF`のどちらにもなるため、statごとの差はない。
    return ["BUFF", "DEBUFF"];
  }
  return STATUS_AILMENT_CONTINUOUS_DAMAGE_KINDS.some((ailment) => ailment === value)
    ? ["DEBUFF", "STATUS"]
    : ["DEBUFF"];
}

/**
 * R-SKL-06（CAP_EFFECT_STEP_CONDITION_SCOPE、Issue #230 RES-004-CONDITION-SCOPE）:
 * ACTION stepの`stepCondition`（step全体を一度だけ評価するgate。falseなら
 * `EffectStepSkipped`）に許可するkind。`TARGET_STATE`/`TARGET_HAS_MARKER`は
 * 対象ごとに真偽が変わりうる（`targetCondition`専用のscope）ため、参照先を
 * 問わず常にここから除外する — Issue #227までの「参照先が異なれば
 * stepワイド扱い」という動的な分岐をやめ、フィールドの型自体でscopeを
 * 固定する（DoD「型レベルで両スコープを区別する」）。`TARGET_HAS_EFFECT`と
 * その個数版`TARGET_EFFECT_COUNT`（Issue #649）も同じ理由で除外する。
 */
export const STEP_CONDITION_KINDS: ReadonlySet<ConditionKind> = new Set(
  CONDITION_KINDS.filter(
    (kind) =>
      kind !== "TARGET_STATE" &&
      kind !== "TARGET_HAS_MARKER" &&
      kind !== "TARGET_HAS_EFFECT" &&
      kind !== "TARGET_EFFECT_COUNT" &&
      kind !== "ATTRIBUTE_ADVANTAGE" &&
      // R-PS-09: PSの発動判定専用。EffectStep評価器は処理しない。
      kind !== "SELECTED_TARGET_STATE" &&
      // R-PS-04: PSの発動判定専用（契機となったスキル使用の命中・対象を参照する）。
      kind !== "TRIGGER_SKILL_USE_HIT" &&
      kind !== "TRIGGER_SKILL_USE_TARGET" &&
      // R-HEAL-04: PS・メモリーの発動判定専用（所有者と契機イベントの役割の関係を見る）。
      kind !== "EVENT_UNIT",
  ),
);

/**
 * ACTION stepの`targetCondition`（対象ごとに個別評価するfilter。false の
 * 対象だけをこのstepの`actions`適用から除外し、全対象falseなら対象0件の
 * `SKIPPED` LastResultになる、R-SKL-08）に許可するkind。`TARGET_SET_COUNT`
 * （集合全体で1回だけ評価する）や`LAST_RESULT`等のstep全体スコープの
 * kindは、意味的に「対象ごと」に評価できないため`stepCondition`専用とする。
 * `EVENT_PAYLOAD`（CAP_TRIGGER_PAYLOAD_IN_RESOLUTION、Issue #247 M7-001D）は
 * 値自体は対象によらず一定（トリガーイベントのpayload）だが、
 * `TARGET_STATE`/`TARGET_HAS_MARKER`とANDで組み合わせて「対象がXである、
 * かつトリガーイベントのpayloadがYである」という対象ごとのfilterを
 * 表現できるようにするため、ここでも許可する。
 */
export const TARGET_CONDITION_KINDS: ReadonlySet<ConditionKind> = new Set([
  "TRUE",
  "AND",
  "OR",
  "NOT",
  "TARGET_STATE",
  "TARGET_HAS_MARKER",
  "TARGET_HAS_EFFECT",
  "TARGET_EFFECT_COUNT",
  "ATTRIBUTE_ADVANTAGE",
  "EVENT_PAYLOAD",
]);

/**
 * `condition`ツリー（AND/OR/NOTを再帰的に見る）が`allowedKinds`だけで
 * 構成されているかを検証する。ACTION stepの`stepCondition`/`targetCondition`
 * それぞれのscope制約（Issue #230）に使う。
 */
export function assertConditionKindsWithin(
  condition: ConditionDefinition,
  allowedKinds: ReadonlySet<ConditionKind>,
  path: string,
): void {
  if (!allowedKinds.has(condition.kind)) {
    throw new DomainValidationError(
      path,
      `kind "${condition.kind}" is not allowed in this scope (allowed: ${[...allowedKinds].join(", ")})`,
    );
  }
  switch (condition.kind) {
    case "AND":
    case "OR":
      condition.conditions.forEach((c, i) =>
        assertConditionKindsWithin(c, allowedKinds, `${path}.conditions[${i}]`),
      );
      return;
    case "NOT":
      assertConditionKindsWithin(condition.condition, allowedKinds, `${path}.condition`);
      return;
    default:
      return;
  }
}

/**
 * `targetCondition`内の`TARGET_STATE`/`TARGET_HAS_MARKER`が、すべてこの
 * ACTION step自身の`target`（`expectedTarget`）を参照しているかを検証する
 * （AND/OR/NOTを再帰的に見る）。`targetCondition`は常に「このstepが今まさに
 * 処理している対象」の filterであり、他の`TargetReference`を参照する
 * 意味を持たない（そうしたければ`stepCondition`側で評価する、Issue #230
 * スコープ外）。
 */
export function assertTargetConditionReferencesOwnTarget(
  condition: ConditionDefinition,
  expectedTarget: TargetReference,
  path: string,
): void {
  switch (condition.kind) {
    case "TARGET_STATE":
    case "TARGET_HAS_MARKER":
    case "TARGET_HAS_EFFECT":
    case "TARGET_EFFECT_COUNT":
    case "ATTRIBUTE_ADVANTAGE":
      if (!targetReferenceEquals(condition.target, expectedTarget)) {
        throw new DomainValidationError(
          `${path}.target`,
          "must reference this ACTION step's own target (targetCondition only filters the step's own target set; a fixed different TargetReference is out of scope, see stepCondition instead)",
        );
      }
      return;
    case "AND":
    case "OR":
      condition.conditions.forEach((c, i) =>
        assertTargetConditionReferencesOwnTarget(c, expectedTarget, `${path}.conditions[${i}]`),
      );
      return;
    case "NOT":
      assertTargetConditionReferencesOwnTarget(
        condition.condition,
        expectedTarget,
        `${path}.condition`,
      );
      return;
    default:
      return;
  }
}

const CONDITION_ALLOWED_KEYS: Record<ConditionKind, readonly string[]> = {
  TRUE: ["kind"],
  AND: ["kind", "conditions"],
  OR: ["kind", "conditions"],
  NOT: ["kind", "condition"],
  TARGET_STATE: ["kind", "target", "field", "op", "value"],
  TARGET_HAS_MARKER: ["kind", "target", "markerId", "markerIds", "countCondition"],
  EVENT_PAYLOAD: ["kind", "field", "op", "value"],
  DAMAGE_MAX_HP_RATIO: ["kind", "field", "op", "value"],
  HP_RATIO_CROSSED: ["kind", "threshold", "direction"],
  LAST_RESULT: ["kind", "field", "op", "value"],
  RUNTIME_COUNTER: ["kind", "counter", "op", "value", "modulo"],
  TURN_NUMBER: ["kind", "op", "value", "modulo"],
  ALIVE_UNIT_COUNT: ["kind", "side", "excludeSelf", "op", "value"],
  SELF_MEMORY_EQUIPPED: ["kind", "memoryDefinitionId"],
  POSITION_RELATION: ["kind", "target", "relation"],
  RESOLUTION_PHASE: ["kind", "phase", "negate"],
  TARGET_SET_COUNT: ["kind", "target", "countOf", "op", "value"],
  TARGET_HAS_EFFECT: [
    "kind",
    "target",
    "categories",
    "continuousDamageKinds",
    "statKinds",
    // DMG-007（Issue #187）: 特定定義由来か・自身が付与したかの絞り込み。
    "effectActionDefinitionIds",
    "grantedBy",
    // Issue #650レビュー: `REMOVE_EFFECTS`が除外する`dispellable: false`との絞り込み。
    "dispellable",
  ],
  // Issue #649: `TARGET_HAS_EFFECT`の個数版。narrowing系フィールドは同一で、
  // `TARGET_SET_COUNT`と同じ`op`/`value`（非負整数のしきい値比較）を加える。
  TARGET_EFFECT_COUNT: [
    "kind",
    "target",
    "categories",
    "continuousDamageKinds",
    "statKinds",
    "effectActionDefinitionIds",
    "grantedBy",
    "dispellable",
    "op",
    "value",
  ],
  ATTRIBUTE_ADVANTAGE: ["kind", "target"],
  SELECTED_TARGET_STATE: ["kind", "selector", "field", "op", "value"],
  TRIGGER_SKILL_USE_HIT: ["kind", "target"],
  TRIGGER_SKILL_USE_TARGET: ["kind", "target"],
  TRIGGER_SKILL_USE_DAMAGE: ["kind", "field", "op", "value"],
  EVENT_UNIT: ["kind", "role", "relation"],
};

/**
 * `TRIGGER_UNIT`を`target`に取れる条件。役割を務めた1体の状態と所持だけを調べ、位置関係・
 * 属性相性・集合の数・契機の使用の実績は対象にしない。
 */
const EVENT_UNIT_TARGET_CONDITION_KINDS: ReadonlySet<ConditionKind> = new Set([
  "TARGET_STATE",
  "TARGET_HAS_MARKER",
  "TARGET_HAS_EFFECT",
  "TARGET_EFFECT_COUNT",
]);

/** `EVENT_UNIT.relation`: 役割を務めたユニットと、条件を評価する所有者の関係。 */
export const EVENT_UNIT_RELATIONS = ["SELF", "ALLY", "OTHER_ALLY", "ENEMY"] as const;
export type EventUnitRelation = (typeof EVENT_UNIT_RELATIONS)[number];

/** 効果の付与者の絞り込み。`SELF`は条件を評価しているユニット自身。 */
export type GrantedByReference = "SELF" | EventUnitReference;
const SIDES = ["ALLY", "ENEMY", "ALL"] as const;

/** `14_Catalog定義スキーマ.md`「POSITION_RELATION」。「目の前」（R-TGT-05）と「隣接」（R-TGT-04）。 */
export const POSITION_RELATIONS = ["IN_FRONT_OF", "ADJACENT_ORTHOGONAL"] as const;
export type PositionRelation = (typeof POSITION_RELATIONS)[number];

/** R-PS-01: `HP_RATIO_CROSSED`の向き。HPが減って閾値を跨ぐ`DOWN`だけを実装する。 */
export const HP_RATIO_CROSSING_DIRECTIONS = ["DOWN"] as const;
export type HpRatioCrossingDirection = (typeof HP_RATIO_CROSSING_DIRECTIONS)[number];

/** `14_Catalog定義スキーマ.md`「RESOLUTION_PHASE」（M6、Issue #144）。 */
export const RESOLUTION_PHASES = ["BATTLE_START", "TURN_START", "TURN_END"] as const;
export type ResolutionPhase = (typeof RESOLUTION_PHASES)[number];

/**
 * `14_Catalog定義スキーマ.md`「TARGET_SET_COUNT」（`POST_DAMAGE_SURVIVAL_BRANCH`、
 * DMG-003、Issue #196）。集合の生存側・戦闘不能側のどちらを数えるか。
 */
export const TARGET_SET_COUNT_OF = ["ALIVE", "DEFEATED"] as const;
export type TargetSetCountOf = (typeof TARGET_SET_COUNT_OF)[number];

export type { MarkerCountCondition } from "./marker-count-condition.js";

export type ConditionDefinition =
  | { readonly kind: "TRUE" }
  | { readonly kind: "AND"; readonly conditions: readonly ConditionDefinition[] }
  | { readonly kind: "OR"; readonly conditions: readonly ConditionDefinition[] }
  | { readonly kind: "NOT"; readonly condition: ConditionDefinition }
  | {
      readonly kind: "TARGET_STATE";
      readonly target: TargetReference;
      readonly field: TargetStateField;
      readonly op: ComparisonOperator;
      readonly value: JsonPrimitive;
    }
  | ({
      readonly kind: "TARGET_HAS_MARKER";
      readonly target: TargetReference;
      readonly countCondition?: MarkerCountCondition;
    } & MarkerReference)
  | {
      readonly kind: "EVENT_PAYLOAD";
      readonly field: string;
      readonly op: ComparisonOperator;
      readonly value: JsonPrimitive;
    }
  | {
      /**
       * R-PS-01: イベントpayloadの被弾量field（例: `HitPointReduced`の
       * `hitPointDamage`）を`TRIGGER_TARGET`（被弾ユニット）の最大HPで割った比率を
       * `op`/`value`と比較する。`EVENT_PAYLOAD`のリテラル比較では最大HP相対の
       * 「1ヒットで最大HP×N%以上」を表せないため、比率の算出を評価器が担う。
       */
      readonly kind: "DAMAGE_MAX_HP_RATIO";
      readonly field: string;
      readonly op: ComparisonOperator;
      readonly value: number;
    }
  | {
      /**
       * R-PS-01: trigger payloadの`hpBefore`/`hpAfter`を被弾ユニットの最大HPで割った
       * 比率が、`threshold`を上から下へ跨いだ（減少前 > threshold かつ 減少後 ≦ threshold）
       * ときだけ成立する（raw原文「HPが50%以下になった際」）。現在HPの比率だけを見る
       * `TARGET_STATE HP_RATIO`は、閾値以下にいる間の被弾すべてで成立してしまう。
       * `direction`は現状`DOWN`だけを実装する。
       */
      readonly kind: "HP_RATIO_CROSSED";
      readonly threshold: number;
      readonly direction: HpRatioCrossingDirection;
    }
  | {
      readonly kind: "LAST_RESULT";
      readonly field: string;
      readonly op: ComparisonOperator;
      readonly value: JsonPrimitive;
    }
  | {
      readonly kind: "RUNTIME_COUNTER";
      readonly counter: RuntimeCounterId;
      readonly op: ComparisonOperator;
      readonly value: number;
      readonly modulo?: number;
    }
  | {
      readonly kind: "TURN_NUMBER";
      readonly op: ComparisonOperator;
      readonly value: number;
      readonly modulo?: number;
    }
  | {
      readonly kind: "ALIVE_UNIT_COUNT";
      readonly side: Side;
      readonly excludeSelf: boolean;
      readonly op: ComparisonOperator;
      readonly value: number;
    }
  /**
   * `SELF_MEMORY_EQUIPPED`（Issue #674）: 自身（`owner`）を含む陣営の編成に
   * 指定`memoryDefinitionId`のメモリーが装備されているかを判定する。`owner`が
   * 無いMemory評価文脈では`ownerSide`を基準にする（`ALIVE_UNIT_COUNT`と同じ
   * owner/ownerSide解決規則、`trigger-condition-evaluator.ts`）。
   */
  | {
      readonly kind: "SELF_MEMORY_EQUIPPED";
      readonly memoryDefinitionId: MemoryDefinitionId;
    }
  | {
      readonly kind: "POSITION_RELATION";
      readonly target: TargetReference;
      readonly relation: PositionRelation;
    }
  | {
      readonly kind: "RESOLUTION_PHASE";
      readonly phase: ResolutionPhase;
      readonly negate: boolean;
    }
  | {
      readonly kind: "TARGET_SET_COUNT";
      readonly target: TargetReference;
      /**
       * `POST_DAMAGE_SURVIVAL_BRANCH`（DMG-003、Issue #196）: 集合のどちら側を
       * 数えるか。省略時は`ALIVE`で、Issue #227時点からの既定の意味（生存数）を
       * そのまま保つ。`DEFEATED`は補集合（戦闘不能の構成員数）を数え、
       * 「この攻撃で敵を倒した場合」を`LAST_ACTION_TARGETS`と組み合わせて
       * 表現するために存在する — 対象集合の大きさは実行時にしか分からないため、
       * `ALIVE`側のしきい値（`生存数 < 集合の大きさ`）では表せない。
       */
      readonly countOf: TargetSetCountOf;
      readonly op: ComparisonOperator;
      readonly value: number;
    }
  | {
      readonly kind: "TARGET_HAS_EFFECT";
      readonly target: TargetReference;
      /** 少なくとも1つに一致する`AppliedEffect`を対象が保持していれば真。 */
      readonly categories: readonly TargetHasEffectCategory[];
      /** 指定時、一致対象を`APPLY_CONTINUOUS_DAMAGE`のこの種別（毒・炎上）へ絞る。 */
      readonly continuousDamageKinds?: readonly ContinuousDamageKind[];
      /** 指定時、一致対象を`APPLY_STAT_MOD`のこの補正stat（攻撃力など）へ絞る。 */
      readonly statKinds?: readonly StatKind[];
      /**
       * DMG-007（Issue #187）: 指定時、一致対象をこのEffectAction定義由来の付与へ絞る
       * （`EFFECT_IMMUNITY.effectActionDefinitionIds`と同じ参照方式）。
       * `TARGET_HAS_EFFECT_CATEGORIES`が`SPECIFIC_EFFECT`を分類軸として拒否するのは
       * 「特定の効果か」が分類ではなく定義IDの直接一致だからであり、その一致を表す
       * 正しい場所がこのfieldである。production例は`SKL_DOROTHEA_PIONEER_PS2`
       * 「自身がダメージリンクを付与した敵が倒された際」。
       */
      readonly effectActionDefinitionIds?: readonly EffectActionDefinitionId[];
      /**
       * DMG-007（Issue #187）: 指定時、一致対象を「この条件を評価しているユニット自身が
       * 付与した」（`SELF`）か、契機イベントの役割を務めたユニットが付与した
       * （`TRIGGER_UNIT`、PSの発動条件だけ）インスタンスへ絞る（`AppliedEffect.sourceUnitId`との一致）。
       * `SELF`は`SKL_DOROTHEA_PIONEER_PS2`の「**自身が**付与したダメージリンク」を
       * 定義IDだけに頼らず表すために存在する（同名ユニットが両陣営に居る場合、定義IDの
       * 一致だけでは他者が付与したリンクも拾ってしまう）。
       */
      readonly grantedBy?: GrantedByReference;
      /**
       * Issue #650レビュー: 指定時、一致対象を`duration.definition.dispellable`の
       * この値へ絞る。`REMOVE_EFFECTS`は`dispellable: false`を常に除外する
       * （`effect-removal-service.ts`）ため、「`REMOVE_EFFECTS`が解除できる分だけ
       * 数える／持っているか問う」ガード（production例:
       * `SKL_YURIA_JOKER_PS2`「解除可能なバフを２つ以上所持していない場合、
       * このスキルは発動しない」）はこのnarrowingが無いと、解除不可な同カテゴリの
       * 効果まで数えてしまい、実際には0〜1件しか解除しないのにガードを通過できる。
       */
      readonly dispellable?: boolean;
    }
  | {
      /**
       * Issue #649: `TARGET_HAS_EFFECT`の個数版。同じnarrowing規約
       * （`categories`/`continuousDamageKinds`/`statKinds`/
       * `effectActionDefinitionIds`/`grantedBy`/`dispellable`）に一致する
       * `AppliedEffect`の件数を、`TARGET_SET_COUNT`と同じ`op`/`value`
       * （非負整数）で比較する。
       */
      readonly kind: "TARGET_EFFECT_COUNT";
      readonly target: TargetReference;
      readonly categories: readonly TargetHasEffectCategory[];
      readonly continuousDamageKinds?: readonly ContinuousDamageKind[];
      readonly statKinds?: readonly StatKind[];
      readonly effectActionDefinitionIds?: readonly EffectActionDefinitionId[];
      readonly grantedBy?: GrantedByReference;
      /** Issue #650レビュー: `TARGET_HAS_EFFECT.dispellable`と同じnarrowing。 */
      readonly dispellable?: boolean;
      readonly op: NumericComparisonOperator;
      readonly value: number;
    }
  | {
      /**
       * R-ATR-05: 条件を評価しているユニット自身（`SELF`）が`target`に対して有利属性か。
       * ダメージの属性倍率と同じ判定（防御側はメイン属性だけ、攻撃側はメインが
       * 有利でなければサブ属性で再判定、R-ATR-01/03）を使う。`TARGET_STATE`の
       * `ATTRIBUTE`は対象のサブ属性も含む存在量化（R-ATR-04）のため代用できない。
       */
      readonly kind: "ATTRIBUTE_ADVANTAGE";
      readonly target: TargetReference;
    }
  | {
      /**
       * R-PS-09: 評価時点で`selector`を副作用なしに解決し、選ばれたユニットの
       * いずれかが`TARGET_STATE`と同じ`field`/`op`/`value`を満たすか。PSの
       * trigger条件・`activationCondition`は解決済みTargetBindingを持たないため、
       * 「最も遠い敵が○属性でない場合は発動しない」をこの条件で表す。0件は不成立。
       */
      readonly kind: "SELECTED_TARGET_STATE";
      readonly selector: TargetSelectorDefinition;
      readonly field: TargetStateField;
      readonly op: ComparisonOperator;
      readonly value: JsonPrimitive;
    }
  | {
      /**
       * R-PS-04: このPSの契機イベントが属するスキル使用が、`target`のいずれかへ
       * 1ヒット以上命中したか（全ヒット回避だけが不成立、`hitCondition`と同じ単位）。
       * 「元の攻撃の先頭対象が回避した場合は発動しない」をPSの発動判定で表す。
       */
      readonly kind: "TRIGGER_SKILL_USE_HIT";
      readonly target: TargetReference;
    }
  | {
      /**
       * R-PS-04: このPSの契機イベントが属するスキル使用が、`target`のいずれかへ実際に
       * EffectActionを処理したか（実行されなかった分岐の候補は含まない）。「自身以外の
       * 味方のPSを自身が受けたとき」を、他の味方の自己バフや自身を含まないPSと区別する。
       */
      readonly kind: "TRIGGER_SKILL_USE_TARGET";
      readonly target: TargetReference;
    }
  | {
      /**
       * R-SKL-08: PS所有者が、このPSの契機イベントが属するスキル使用全体で与えた
       * （`DEALT`）・受けた（`RECEIVED`）計算ダメージ（シールド吸収・残HP制限前）の合計を
       * `value`と比べる。「攻撃で与えたダメージが10以下の場合」を契機の1ヒットではなく
       * 元の攻撃全体で判定するために使う。PSのresolution stepの`stepCondition`専用。
       */
      readonly kind: "TRIGGER_SKILL_USE_DAMAGE";
      readonly field: TriggerSkillUseDamageField;
      readonly op: ComparisonOperator;
      readonly value: number;
    }
  | {
      /**
       * R-HEAL-04: 契機イベントで`role`を務めたユニットが、条件の所有者（PS所有者、または
       * メモリーの陣営）から見て`relation`に当たるか。発生元・対象の選別（`sourceSelector`・
       * `targetSelector`）とは独立で、本人かどうかはリンクの付与者ではなく保持者で判定する。
       */
      readonly kind: "EVENT_UNIT";
      readonly role: EventUnitRole;
      readonly relation: EventUnitRelation;
    };

/**
 * EffectStep評価器（`effect-step-condition-evaluator.ts`の`evaluateEffectStepCondition`）が
 * 扱わないkind。trigger専用kind・PSの発動判定専用kindのほか、`RUNTIME_COUNTER`等は
 * PSの発動判定の評価器（`battle/triggering`）だけが評価する。評価器はこの一覧に無い
 * kindを必ず処理することを型で保証するため、kindを追加したら評価器か一覧の一方へ必ず入る。
 */
export const EFFECT_STEP_UNEVALUABLE_CONDITION_KINDS = [
  "DAMAGE_MAX_HP_RATIO",
  "HP_RATIO_CROSSED",
  "RUNTIME_COUNTER",
  "TURN_NUMBER",
  "ALIVE_UNIT_COUNT",
  "SELF_MEMORY_EQUIPPED",
  "POSITION_RELATION",
  "RESOLUTION_PHASE",
  "SELECTED_TARGET_STATE",
  "TRIGGER_SKILL_USE_HIT",
  "TRIGGER_SKILL_USE_TARGET",
  "EVENT_UNIT",
] as const satisfies readonly ConditionDefinition["kind"][];
export type EffectStepUnevaluableConditionKind =
  (typeof EFFECT_STEP_UNEVALUABLE_CONDITION_KINDS)[number];

/**
 * R-ACT-02: AS/EXの`activationCondition`を行動選択時に評価できないkind。行動選択の評価器
 * （`activation-condition-evaluator.ts`）はEffectStep評価器を、直前の効果結果・契機イベントの
 * payload・契機のスキル使用の合計を渡さずに呼ぶため、それらを読むkindも評価できない。
 */
export const ACTION_SELECTION_UNEVALUABLE_CONDITION_KINDS = [
  ...EFFECT_STEP_UNEVALUABLE_CONDITION_KINDS,
  "LAST_RESULT",
  "EVENT_PAYLOAD",
  "TRIGGER_SKILL_USE_DAMAGE",
] as const satisfies readonly ConditionDefinition["kind"][];

export interface ConditionDefinitionInput {
  readonly kind: string;
  readonly threshold?: number;
  readonly direction?: string;
  readonly conditions?: readonly ConditionDefinitionInput[];
  readonly condition?: ConditionDefinitionInput;
  readonly target?: TargetReferenceInput;
  readonly field?: string;
  readonly op?: string;
  readonly value?: JsonPrimitive;
  readonly markerId?: string;
  readonly markerIds?: readonly string[];
  readonly memoryDefinitionId?: string;
  readonly effectActionDefinitionIds?: readonly string[];
  readonly grantedBy?: string | { readonly kind: string; readonly role?: string };
  readonly role?: string;
  readonly countCondition?: { readonly op: string; readonly value: number };
  readonly counter?: string;
  readonly modulo?: number;
  readonly side?: string;
  readonly excludeSelf?: boolean;
  readonly relation?: string;
  readonly phase?: string;
  readonly negate?: boolean;
  readonly countOf?: string;
  readonly categories?: readonly string[];
  readonly continuousDamageKinds?: readonly string[];
  readonly statKinds?: readonly string[];
  readonly dispellable?: boolean;
  readonly selector?: TargetSelectorDefinitionInput;
}

/** R-PS-09: 選択結果をTargetBinding無しで評価するため、BINDING参照は一切宣言できない。 */
const NO_TARGET_BINDINGS: TargetBindingScope = new Set();

function requireField<K extends keyof ConditionDefinitionInput>(
  input: ConditionDefinitionInput,
  key: K,
  path: string,
): NonNullable<ConditionDefinitionInput[K]> {
  const value = input[key];
  if (value === undefined) {
    throw new DomainValidationError(`${path}.${key}`, "is required");
  }
  return value;
}

function requireNumberField(input: ConditionDefinitionInput, path: string): number {
  const value = requireField(input, "value", path);
  if (typeof value !== "number") {
    throw new DomainValidationError(`${path}.value`, `must be a number, got ${typeof value}`);
  }
  assertFinite(value, `${path}.value`);
  return value;
}

function createOperator(input: ConditionDefinitionInput, path: string): ComparisonOperator {
  const op = requireField(input, "op", path);
  assertEnumValue(op, COMPARISON_OPERATORS, `${path}.op`);
  return op;
}

/** `TARGET_STATE`／`SELECTED_TARGET_STATE`が共有する`field`と、fieldの型に合う`value`。 */
function createTargetStateComparison(
  input: ConditionDefinitionInput,
  path: string,
): { readonly field: TargetStateField; readonly value: JsonPrimitive } {
  const field = requireField(input, "field", path);
  assertEnumValue(field, TARGET_STATE_FIELDS, `${path}.field`);
  const value = requireField(input, "value", path);
  const expectedType = TARGET_STATE_FIELD_TYPES[field];
  if (typeof value !== expectedType) {
    throw new DomainValidationError(
      `${path}.value`,
      `must be of type ${expectedType} for field "${field}", got ${typeof value}`,
    );
  }
  // 盤面のユニットは必ずどちらかの陣営に属するため、`ALL`を許すと常に不成立の条件になる。
  if (field === "SIDE") {
    assertEnumValue(value as string, TARGET_STATE_SIDES, `${path}.value`);
  }
  return { field, value };
}

/** 件数の比較に配列用の`IN`/`CONTAINS`を許すと、実行時に必ず不成立になる定義が読み込めてしまう。 */
function createNumericOperator(
  input: ConditionDefinitionInput,
  path: string,
): NumericComparisonOperator {
  const op = requireField(input, "op", path);
  assertEnumValue(op, NUMERIC_COMPARISON_OPERATORS, `${path}.op`);
  return op;
}

/**
 * DMG-007（Issue #187）: `TARGET_HAS_EFFECT.effectActionDefinitionIds`を検証して、
 * 指定がある場合だけ持つ部分オブジェクトを返す。`REMOVE_EFFECTS`/`EFFECT_IMMUNITY`の
 * 同名fieldと同じく、空配列（一致しようのない照会）とID体系に合わない値を拒否する。
 * 参照先の定義が実在するかは`DANGLING_REFERENCE`（`catalog-integrity.ts`）が担う。
 */
function createEffectActionDefinitionIdsNarrowing(
  input: ConditionDefinitionInput,
  path: string,
): { readonly effectActionDefinitionIds?: readonly EffectActionDefinitionId[] } {
  const values = input.effectActionDefinitionIds;
  if (values === undefined) {
    return {};
  }
  assertNonEmptyArray(values, `${path}.effectActionDefinitionIds`);
  return {
    effectActionDefinitionIds: values.map((value, i) =>
      createEffectActionDefinitionId(value, `${path}.effectActionDefinitionIds[${i}]`),
    ),
  };
}

/**
 * `grantedBy`を検証する。`SELF`（この条件を評価しているユニット自身）と、契機イベントの
 * 役割を指す`TRIGGER_UNIT`だけが付与者を1体に決められるため、他の値は拒否する。
 */
function createGrantedByNarrowing(
  input: ConditionDefinitionInput,
  path: string,
): { readonly grantedBy?: GrantedByReference } {
  const value = input.grantedBy;
  if (value === undefined) {
    return {};
  }
  const grantedByPath = `${path}.grantedBy`;
  if (typeof value === "string") {
    assertEnumValue(value, ["SELF"] as const, grantedByPath);
    return { grantedBy: value };
  }
  assertKnownKeys(value, ["kind", "role"], grantedByPath);
  assertEnumValue(value.kind, ["TRIGGER_UNIT"] as const, `${grantedByPath}.kind`);
  const role = createEventUnitRole(value.role, `${grantedByPath}.role`);
  return { grantedBy: { kind: value.kind, role } };
}

/**
 * Issue #650レビュー: `TARGET_HAS_EFFECT`/`TARGET_EFFECT_COUNT.dispellable`を検証する。
 * `AppliedEffect.duration.definition.dispellable`との一致で絞り込む（`REMOVE_EFFECTS`が
 * `dispellable: false`を常に除外するのと同じ軸）。
 */
function createDispellableNarrowing(
  input: ConditionDefinitionInput,
  path: string,
): { readonly dispellable?: boolean } {
  const value = input.dispellable;
  if (value === undefined) {
    return {};
  }
  assertBoolean(value, `${path}.dispellable`);
  return { dispellable: value };
}

/**
 * `TARGET_HAS_EFFECT`の絞り込みfield（`continuousDamageKinds`/`statKinds`）を
 * 検証して、指定がある場合だけ持つ部分オブジェクトを返す。空配列と未知値のほか、
 * `categories`から到達できない値（`reachableCategoriesOf`）も拒否する。
 */
function createNarrowing<Field extends "continuousDamageKinds" | "statKinds", Value extends string>(
  input: ConditionDefinitionInput,
  field: Field,
  allowedValues: readonly Value[],
  categories: readonly TargetHasEffectCategory[],
  path: string,
): { readonly [K in Field]?: readonly Value[] } {
  const values = input[field];
  if (values === undefined) {
    return {};
  }
  assertNonEmptyArray(values, `${path}.${field}`);
  values.forEach((value, i) => {
    assertEnumValue(value, allowedValues, `${path}.${field}[${i}]`);
    const reachable = reachableCategoriesOf(field, value);
    if (!reachable.some((category) => categories.includes(category))) {
      throw new DomainValidationError(
        `${path}.${field}[${i}]`,
        `"${value}" is only ever classified as ${reachable.join("/")}, so it can never match the queried "categories" (${categories.join("/")}) at evaluation time`,
      );
    }
  });
  return { [field]: values as readonly Value[] } as { readonly [K in Field]?: readonly Value[] };
}

export function createConditionDefinition(
  input: ConditionDefinitionInput,
  path: string,
  scope: TargetBindingScope | undefined,
): ConditionDefinition {
  assertEnumValue(input.kind, CONDITION_KINDS, `${path}.kind`);
  assertKnownKeys(input, CONDITION_ALLOWED_KEYS[input.kind], path);
  if (input.target?.kind === "TRIGGER_UNIT" && !EVENT_UNIT_TARGET_CONDITION_KINDS.has(input.kind)) {
    throw new DomainValidationError(
      `${path}.target.kind`,
      `"TRIGGER_UNIT" cannot be the target of ${input.kind} (only ${[...EVENT_UNIT_TARGET_CONDITION_KINDS].join("/")})`,
    );
  }

  switch (input.kind) {
    case "TRUE":
      return { kind: "TRUE" };
    case "AND":
    case "OR": {
      const conditions = requireField(input, "conditions", path);
      assertNonEmptyArray(conditions, `${path}.conditions`);
      return {
        kind: input.kind,
        conditions: conditions.map((c, i) =>
          createConditionDefinition(c, `${path}.conditions[${i}]`, scope),
        ),
      };
    }
    case "NOT": {
      const condition = requireField(input, "condition", path);
      return {
        kind: "NOT",
        condition: createConditionDefinition(condition, `${path}.condition`, scope),
      };
    }
    case "TARGET_STATE": {
      const target = requireField(input, "target", path);
      const { field, value } = createTargetStateComparison(input, path);
      return {
        kind: "TARGET_STATE",
        target: createTargetReference(target, `${path}.target`, scope),
        field,
        op: createOperator(input, path),
        value,
      };
    }
    case "ATTRIBUTE_ADVANTAGE": {
      const target = requireField(input, "target", path);
      return {
        kind: "ATTRIBUTE_ADVANTAGE",
        target: createTargetReference(target, `${path}.target`, scope),
      };
    }
    case "TRIGGER_SKILL_USE_HIT":
    case "TRIGGER_SKILL_USE_TARGET": {
      const target = requireField(input, "target", path);
      return {
        kind: input.kind,
        target: createTargetReference(target, `${path}.target`, scope),
      };
    }
    case "SELECTED_TARGET_STATE": {
      const selectorInput = requireField(input, "selector", path);
      const selector = createTargetSelectorDefinition(
        selectorInput,
        `${path}.selector`,
        NO_TARGET_BINDINGS,
      );
      if (selector.kind !== "SELECT") {
        throw new DomainValidationError(
          `${path}.selector.kind`,
          `must be "SELECT" (a "${selector.kind}" selector needs resolved TargetBindings, which a PS activation check does not have)`,
        );
      }
      // R-TGT-11: 発動判定は抽選しない（乱数を消費しない）ため、抽選する
      // セレクタでは判定した対象と実際の対象が食い違う。
      for (
        let current: TargetSelectorDefinition | undefined = selector;
        current !== undefined;
        current = current.fallback
      ) {
        if (current.order.includes("RANDOM")) {
          throw new DomainValidationError(
            `${path}.selector.order`,
            'order key "RANDOM" cannot be used by SELECTED_TARGET_STATE — the PS activation check resolves without drawing (R-TGT-11)',
          );
        }
        // R-PS-09: 発動判定の選択は、契機の対象を渡さずに評価する。
        if (current.order.includes("TRIGGER_TARGET_FIRST")) {
          throw new DomainValidationError(
            `${path}.selector.order`,
            'order key "TRIGGER_TARGET_FIRST" cannot be used by SELECTED_TARGET_STATE — its selection has no trigger context (R-TGT-13)',
          );
        }
      }
      const { field, value } = createTargetStateComparison(input, path);
      return {
        kind: "SELECTED_TARGET_STATE",
        selector,
        field,
        op: createOperator(input, path),
        value,
      };
    }
    case "TARGET_HAS_MARKER": {
      const target = requireField(input, "target", path);
      return {
        kind: "TARGET_HAS_MARKER",
        target: createTargetReference(target, `${path}.target`, scope),
        ...createMarkerReference(input, path),
        ...(input.countCondition !== undefined
          ? {
              countCondition: createMarkerCountCondition(
                input.countCondition,
                `${path}.countCondition`,
              ),
            }
          : {}),
      };
    }
    case "EVENT_PAYLOAD":
    case "LAST_RESULT": {
      const field = requireField(input, "field", path);
      const value = requireField(input, "value", path);
      return { kind: input.kind, field, op: createOperator(input, path), value };
    }
    case "DAMAGE_MAX_HP_RATIO": {
      const field = requireField(input, "field", path);
      const value = requireNumberField(input, path);
      return { kind: "DAMAGE_MAX_HP_RATIO", field, op: createOperator(input, path), value };
    }
    case "HP_RATIO_CROSSED": {
      const threshold = requireField(input, "threshold", path);
      if (typeof threshold !== "number") {
        throw new DomainValidationError(
          `${path}.threshold`,
          `must be a number, got ${typeof threshold}`,
        );
      }
      assertFinite(threshold, `${path}.threshold`);
      // 比率は0〜1にしか存在しないため、範囲外の閾値は跨ぎが決して起きない。
      if (threshold < 0 || threshold > 1) {
        throw new DomainValidationError(
          `${path}.threshold`,
          `must be within 0..1, got ${threshold}`,
        );
      }
      const direction = requireField(input, "direction", path);
      assertEnumValue(direction, HP_RATIO_CROSSING_DIRECTIONS, `${path}.direction`);
      return { kind: "HP_RATIO_CROSSED", threshold, direction };
    }
    case "RUNTIME_COUNTER": {
      const counter = createRuntimeCounterId(
        requireField(input, "counter", path),
        `${path}.counter`,
      );
      const value = requireNumberField(input, path);
      const op = createOperator(input, path);
      if (input.modulo === undefined) {
        return { kind: "RUNTIME_COUNTER", counter, op, value };
      }
      assertInteger(input.modulo, `${path}.modulo`, { min: 1 });
      return { kind: "RUNTIME_COUNTER", counter, op, value, modulo: input.modulo };
    }
    case "TRIGGER_SKILL_USE_DAMAGE": {
      const field = requireField(input, "field", path);
      assertEnumValue(field, TRIGGER_SKILL_USE_DAMAGE_FIELDS, `${path}.field`);
      return {
        kind: "TRIGGER_SKILL_USE_DAMAGE",
        field,
        op: createOperator(input, path),
        value: requireNumberField(input, path),
      };
    }
    case "EVENT_UNIT": {
      const relation = requireField(input, "relation", path);
      assertEnumValue(relation, EVENT_UNIT_RELATIONS, `${path}.relation`);
      return {
        kind: "EVENT_UNIT",
        role: createEventUnitRole(input.role, `${path}.role`),
        relation,
      };
    }
    case "TURN_NUMBER": {
      const value = requireNumberField(input, path);
      const op = createOperator(input, path);
      if (input.modulo === undefined) {
        return { kind: "TURN_NUMBER", op, value };
      }
      assertInteger(input.modulo, `${path}.modulo`, { min: 1 });
      return { kind: "TURN_NUMBER", op, value, modulo: input.modulo };
    }
    case "ALIVE_UNIT_COUNT": {
      const side = requireField(input, "side", path);
      assertEnumValue(side, SIDES, `${path}.side`);
      let excludeSelf = false;
      if (input.excludeSelf !== undefined) {
        assertBoolean(input.excludeSelf, `${path}.excludeSelf`);
        excludeSelf = input.excludeSelf;
      }
      const value = requireNumberField(input, path);
      return {
        kind: "ALIVE_UNIT_COUNT",
        side,
        excludeSelf,
        op: createOperator(input, path),
        value,
      };
    }
    case "SELF_MEMORY_EQUIPPED": {
      const memoryDefinitionId = createMemoryDefinitionId(
        requireField(input, "memoryDefinitionId", path),
        `${path}.memoryDefinitionId`,
      );
      return { kind: "SELF_MEMORY_EQUIPPED", memoryDefinitionId };
    }
    case "POSITION_RELATION": {
      const target = requireField(input, "target", path);
      const relation = requireField(input, "relation", path);
      assertEnumValue(relation, POSITION_RELATIONS, `${path}.relation`);
      return {
        kind: "POSITION_RELATION",
        target: createTargetReference(target, `${path}.target`, scope),
        relation,
      };
    }
    case "RESOLUTION_PHASE": {
      const phase = requireField(input, "phase", path);
      assertEnumValue(phase, RESOLUTION_PHASES, `${path}.phase`);
      let negate = false;
      if (input.negate !== undefined) {
        assertBoolean(input.negate, `${path}.negate`);
        negate = input.negate;
      }
      return { kind: "RESOLUTION_PHASE", phase, negate };
    }
    case "TARGET_SET_COUNT": {
      const target = requireField(input, "target", path);
      const op = createOperator(input, path);
      const value = requireField(input, "value", path);
      if (typeof value !== "number") {
        throw new DomainValidationError(`${path}.value`, `must be a number, got ${typeof value}`);
      }
      assertInteger(value, `${path}.value`, { min: 0 });
      // `POST_DAMAGE_SURVIVAL_BRANCH`（DMG-003、Issue #196）: 省略時は`ALIVE`
      // （Issue #227時点の既定の意味）。
      let countOf: TargetSetCountOf = "ALIVE";
      if (input.countOf !== undefined) {
        assertEnumValue(input.countOf, TARGET_SET_COUNT_OF, `${path}.countOf`);
        countOf = input.countOf;
      }
      return {
        kind: "TARGET_SET_COUNT",
        target: createTargetReference(target, `${path}.target`, scope),
        countOf,
        op,
        value,
      };
    }
    case "TARGET_HAS_EFFECT": {
      const target = requireField(input, "target", path);
      const categories = requireField(input, "categories", path);
      assertNonEmptyArray(categories, `${path}.categories`);
      categories.forEach((category, i) =>
        assertEnumValue(category, TARGET_HAS_EFFECT_CATEGORIES, `${path}.categories[${i}]`),
      );
      const typedCategories = categories as readonly TargetHasEffectCategory[];
      return {
        kind: "TARGET_HAS_EFFECT",
        target: createTargetReference(target, `${path}.target`, scope),
        categories: typedCategories,
        ...createNarrowing(
          input,
          "continuousDamageKinds",
          CONTINUOUS_DAMAGE_KINDS,
          typedCategories,
          path,
        ),
        ...createNarrowing(input, "statKinds", STAT_KINDS, typedCategories, path),
        ...createEffectActionDefinitionIdsNarrowing(input, path),
        ...createGrantedByNarrowing(input, path),
        ...createDispellableNarrowing(input, path),
      };
    }
    case "TARGET_EFFECT_COUNT": {
      const target = requireField(input, "target", path);
      const categories = requireField(input, "categories", path);
      assertNonEmptyArray(categories, `${path}.categories`);
      categories.forEach((category, i) =>
        assertEnumValue(category, TARGET_HAS_EFFECT_CATEGORIES, `${path}.categories[${i}]`),
      );
      const typedCategories = categories as readonly TargetHasEffectCategory[];
      const op = createNumericOperator(input, path);
      const value = requireField(input, "value", path);
      if (typeof value !== "number") {
        throw new DomainValidationError(`${path}.value`, `must be a number, got ${typeof value}`);
      }
      assertInteger(value, `${path}.value`, { min: 0 });
      return {
        kind: "TARGET_EFFECT_COUNT",
        target: createTargetReference(target, `${path}.target`, scope),
        categories: typedCategories,
        ...createNarrowing(
          input,
          "continuousDamageKinds",
          CONTINUOUS_DAMAGE_KINDS,
          typedCategories,
          path,
        ),
        ...createNarrowing(input, "statKinds", STAT_KINDS, typedCategories, path),
        ...createEffectActionDefinitionIdsNarrowing(input, path),
        ...createGrantedByNarrowing(input, path),
        ...createDispellableNarrowing(input, path),
        op,
        value,
      };
    }
  }
}
