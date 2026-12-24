import { createRuntimeCounterId, type RuntimeCounterId } from "./catalog-ids.js";
import {
  createTriggerDefinition,
  type TriggerDefinition,
  type TriggerDefinitionInput,
} from "./trigger-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertEnumValue,
  assertFinite,
  assertInteger,
  assertKnownKeys,
} from "../../shared/validate.js";

/**
 * `05_ドメインモデル.md`「RuntimeCounter」が列挙するスコープ全体（型としての語彙）。
 */
export const RUNTIME_COUNTER_SCOPES = [
  "BATTLE",
  "BATTLE_UNIT",
  "SKILL_RUNTIME",
  "APPLIED_EFFECT",
  "EFFECT_SEQUENCE",
] as const;
export type RuntimeCounterScope = (typeof RUNTIME_COUNTER_SCOPES)[number];

/**
 * M6/M7が実際に実装するスコープ（Issue #143、EFF-005/Issue #162、EFF-006/Issue #212）。
 * `BATTLE`/`BATTLE_UNIT`は`RuntimeCounterScope`の語彙としては存在するが、
 * `runtime-counter-matcher.ts`の評価器が未実装のため、Catalogロード時点で
 * この2つを拒否する（Catalogが受理した定義が実行時に無条件で例外化する契約は
 * 避ける）。対象12行はいずれも`SKILL_RUNTIME`スコープで表現
 * できるため、この制限は対象外の不完全変換を生まない。
 * `APPLIED_EFFECT`はEFF-005（Issue #162）で`DurationDefinition.counterUpdates`
 * 経由の更新と`expiration.conditions`からの参照を実装したため受理する。
 * `EFFECT_SEQUENCE`はEFF-006（Issue #212）で`EffectSequence.counterUpdates`
 * 経由の更新と、ACTION stepの`condition`からの参照を実装したため受理する
 * （実行時識別子は既存の`SkillUseId`を再利用し、保持先は
 * `BattleUnit.effectSequenceCounters`が担う）。
 */
const IMPLEMENTED_RUNTIME_COUNTER_SCOPES = [
  "SKILL_RUNTIME",
  "APPLIED_EFFECT",
  "EFFECT_SEQUENCE",
] as const;

const RUNTIME_COUNTER_UPDATE_KINDS = ["INCREMENT", "CUMULATIVE_DAMAGE_THRESHOLD", "RESET"] as const;
export type RuntimeCounterUpdateKind = (typeof RUNTIME_COUNTER_UPDATE_KINDS)[number];

/**
 * `R-EFF-11`「解決スコープ終了時にリセットするcounter」（Issue #143）。省略時はcounterが戦闘終了まで持続する（対象12行はすべてこちら）。
 * `RESOLUTION_SCOPE`を指定すると、そのcounterを保持するSkillRuntimeの所有者が
 * 属する1解決スコープ（1行動、またはターン開始・終了などの行動外トップレベル
 * イベント）が終了するたびに破棄し、`RuntimeCounterReset`を発行する。
 */
const RUNTIME_COUNTER_RESET_SCOPES = ["RESOLUTION_SCOPE"] as const;
export type RuntimeCounterResetScope = (typeof RUNTIME_COUNTER_RESET_SCOPES)[number];

/**
 * `CUMULATIVE_DAMAGE_THRESHOLD`の`maxHpRatio`を誰の最大HPで測るか。省略時は
 * `OWNER`（counterの持ち主）。他ユニットの被ダメージを数えるcounterで「そのユニットの
 * 最大HPのX%」を表すには`TRIGGER_TARGET`（被弾したユニット）を指定する。
 */
const CUMULATIVE_MAX_HP_SUBJECTS = ["OWNER", "TRIGGER_TARGET"] as const;
export type CumulativeMaxHpSubject = (typeof CUMULATIVE_MAX_HP_SUBJECTS)[number];

const RUNTIME_COUNTER_UPDATE_ALLOWED_KEYS: Record<RuntimeCounterUpdateKind, readonly string[]> = {
  INCREMENT: ["kind", "counter", "scope", "trigger", "amount", "resetScope"],
  CUMULATIVE_DAMAGE_THRESHOLD: [
    "kind",
    "counter",
    "scope",
    "trigger",
    "maxHpRatio",
    "maxHpOf",
    "resetScope",
  ],
  // `RESET`は加算量も端数比率も持たず、`resetScope`（1解決スコープ終了ごとの破棄）
  // とも独立した契機で0へ戻すため、いずれのキーも受理しない。
  RESET: ["kind", "counter", "scope", "trigger"],
};

/**
 * `RESET`（Issue #553）が受理するスコープ。`APPLIED_EFFECT`は効果インスタンス自身の
 * 失効が、`EFFECT_SEQUENCE`は解決の完了が、それぞれcounterの破棄を必ず兼ねるため、
 * この位置の`RESET`宣言は意味を持たない（宣言できると「破棄したつもりが二重に
 * 破棄されるだけ」の定義を許してしまう）。
 */
const RESET_RUNTIME_COUNTER_SCOPES = ["SKILL_RUNTIME"] as const;

/**
 * `14_Catalog定義スキーマ.md`「RUNTIME_COUNTERの更新契機」（Issue #143で確定）。
 * `trigger`は`TriggerDefinition`と同じ形（eventType/category/sourceSelector/
 * targetSelector/condition）を再利用し、PS発動条件のtriggerと独立にcounterの
 * 増減契機を宣言する。`INCREMENT`は発動回数・N回ごと条件（`RUNTIME_COUNTER_MODULO`）、
 * `CUMULATIVE_DAMAGE_THRESHOLD`は累計ダメージ閾値（`CUMULATIVE_DAMAGE_THRESHOLD_TRIGGER`）
 * に対応する。
 */
export type RuntimeCounterUpdateDefinition =
  | {
      readonly kind: "INCREMENT";
      readonly counter: RuntimeCounterId;
      readonly scope: RuntimeCounterScope;
      readonly trigger: TriggerDefinition;
      readonly amount: number;
      readonly resetScope?: RuntimeCounterResetScope;
    }
  | {
      readonly kind: "CUMULATIVE_DAMAGE_THRESHOLD";
      readonly counter: RuntimeCounterId;
      readonly scope: RuntimeCounterScope;
      readonly trigger: TriggerDefinition;
      readonly maxHpRatio: number;
      readonly maxHpOf?: CumulativeMaxHpSubject;
      readonly resetScope?: RuntimeCounterResetScope;
    }
  /**
   * `RESET`（Issue #553）: `trigger`が成立した時点でcounterの公開値を0へ戻す。
   * 「N到達で発動し、発動時に0へ戻す」PS（`PassiveActivated`契機）のように、
   * 周期が1回の効果処理をまたいで進む契機では`modulo`で周期を表せない
   * （1効果処理中にN到達を通り越し、余剰が次回へ繰り越されてしまう）。
   * `scope`は`SKILL_RUNTIME`だけを受理する。
   */
  | {
      readonly kind: "RESET";
      readonly counter: RuntimeCounterId;
      readonly scope: "SKILL_RUNTIME";
      readonly trigger: TriggerDefinition;
    };

export interface RuntimeCounterUpdateDefinitionInput {
  readonly kind: string;
  readonly counter: string;
  readonly scope: string;
  readonly trigger: TriggerDefinitionInput;
  readonly amount?: number;
  readonly maxHpRatio?: number;
  readonly maxHpOf?: string;
  readonly resetScope?: string;
}

function createResetScope(
  input: RuntimeCounterUpdateDefinitionInput,
  path: string,
): RuntimeCounterResetScope | undefined {
  if (input.resetScope === undefined) {
    return undefined;
  }
  assertEnumValue(input.resetScope, RUNTIME_COUNTER_RESET_SCOPES, `${path}.resetScope`);
  return input.resetScope;
}

export function createRuntimeCounterUpdateDefinition(
  input: RuntimeCounterUpdateDefinitionInput,
  path: string,
): RuntimeCounterUpdateDefinition {
  assertEnumValue(input.kind, RUNTIME_COUNTER_UPDATE_KINDS, `${path}.kind`);
  assertKnownKeys(input, RUNTIME_COUNTER_UPDATE_ALLOWED_KEYS[input.kind], path);
  assertEnumValue(
    input.scope,
    input.kind === "RESET" ? RESET_RUNTIME_COUNTER_SCOPES : IMPLEMENTED_RUNTIME_COUNTER_SCOPES,
    `${path}.scope`,
  );
  const counter = createRuntimeCounterId(input.counter, `${path}.counter`);
  const trigger = createTriggerDefinition(input.trigger, `${path}.trigger`);

  if (input.kind === "RESET") {
    return { kind: "RESET", counter, scope: "SKILL_RUNTIME", trigger };
  }

  const resetScope = createResetScope(input, path);

  if (input.kind === "INCREMENT") {
    if (input.amount === undefined) {
      throw new DomainValidationError(`${path}.amount`, "is required when kind is INCREMENT");
    }
    assertInteger(input.amount, `${path}.amount`, { min: 1 });
    return {
      kind: "INCREMENT",
      counter,
      scope: input.scope,
      trigger,
      amount: input.amount,
      ...(resetScope !== undefined ? { resetScope } : {}),
    };
  }

  if (input.maxHpRatio === undefined) {
    throw new DomainValidationError(
      `${path}.maxHpRatio`,
      "is required when kind is CUMULATIVE_DAMAGE_THRESHOLD",
    );
  }
  assertFinite(input.maxHpRatio, `${path}.maxHpRatio`);
  if (input.maxHpRatio <= 0 || input.maxHpRatio > 1) {
    throw new DomainValidationError(
      `${path}.maxHpRatio`,
      `must be within (0, 1], got ${input.maxHpRatio}`,
    );
  }
  if (input.maxHpOf !== undefined) {
    assertEnumValue(input.maxHpOf, CUMULATIVE_MAX_HP_SUBJECTS, `${path}.maxHpOf`);
  }
  return {
    kind: "CUMULATIVE_DAMAGE_THRESHOLD",
    counter,
    scope: input.scope,
    trigger,
    maxHpRatio: input.maxHpRatio,
    ...(input.maxHpOf !== undefined ? { maxHpOf: input.maxHpOf } : {}),
    ...(resetScope !== undefined ? { resetScope } : {}),
  };
}
