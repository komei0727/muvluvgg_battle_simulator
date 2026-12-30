import {
  assertConditionKindsWithin,
  assertTargetConditionReferencesOwnTarget,
  createConditionDefinition,
  STEP_CONDITION_KINDS,
  TARGET_CONDITION_KINDS,
  type ConditionDefinition,
  type ConditionDefinitionInput,
} from "./condition-definition.js";
import {
  createAttackDefinitions,
  type AttackDefinition,
  type AttackDefinitionInput,
} from "./attack-definition.js";
import {
  createAttackKey,
  createBlindnessGroupKey,
  createEffectActionDefinitionId,
  createTargetBindingId,
  type AttackKey,
  type BlindnessGroupKey,
  type EffectActionDefinitionId,
  type TargetBindingId,
} from "./catalog-ids.js";
import {
  createTargetReference,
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
  createRuntimeCounterUpdateDefinition,
  type RuntimeCounterUpdateDefinition,
  type RuntimeCounterUpdateDefinitionInput,
} from "./runtime-counter-update-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertArray,
  assertBoolean,
  assertEnumValue,
  assertFinite,
  assertInteger,
  assertKnownKeys,
  assertNonEmptyArray,
} from "../../shared/validate.js";

const TRUE_CONDITION: ConditionDefinition = { kind: "TRUE" };

// ---- TargetBindingDefinition ----

export interface TargetBindingDefinition {
  readonly targetBindingId: TargetBindingId;
  readonly selector: TargetSelectorDefinition;
  /**
   * R-TGT-10/R-ACT-02「必要な対象候補」: この binding が0件でもAS/EXを発動不能に
   * しない（隣接splashのような補助対象は、いなくてもスキル自体は成立するため）。
   * 省略時は必須 — R-TGT-05「目の前」のように候補なしが発動不能を意味する binding が
   * 既定側に残る。効果解決層は元から0件のstepを素通りするため、ここが効くのは
   * AS/EX選択時（`action-selection-policy.ts`）だけである。
   */
  readonly optional?: boolean;
  /**
   * R-SKL-01: 省略時は解決開始時に他のbindingと一括で評価する。`ON_FIRST_REFERENCE`は
   * このbindingを参照する最初のトップレベルstepを解決する直前に、その時点の盤面で一度だけ
   * 評価し、以後は固定する。「味方全体を回復した後、最もHP割合の低い味方」のように、
   * 先行stepの結果を見て選び直す対象（`SKL_FLUTE_INFLUENCER_EX`）に使う。
   */
  readonly evaluation?: TargetBindingEvaluation;
}

/** R-SKL-01: bindingを評価する時点。 */
export const TARGET_BINDING_EVALUATIONS = ["ON_FIRST_REFERENCE"] as const;
export type TargetBindingEvaluation = (typeof TARGET_BINDING_EVALUATIONS)[number];

export interface TargetBindingDefinitionInput {
  readonly targetBindingId: string;
  readonly selector: TargetSelectorDefinitionInput;
  readonly optional?: boolean;
  readonly evaluation?: string;
}

const TARGET_BINDING_ALLOWED_KEYS = [
  "targetBindingId",
  "selector",
  "optional",
  "evaluation",
] as const;

function requireTargetBindingEvaluation(value: string, path: string): TargetBindingEvaluation {
  assertEnumValue(value, TARGET_BINDING_EVALUATIONS, path);
  return value;
}

/**
 * R-SKL-01: 遅れて評価するbindingは、開始時に評価する他のbindingの基準（`base`）に
 * できない（基準が未評価のまま派生側を評価することになる）。自身も`SELECT`に限り、
 * 他のbindingを基準にしない。
 */
function assertDeferredBindingsAreLeaves(
  bindings: readonly TargetBindingDefinition[],
  path: string,
): void {
  const deferred = new Set(
    bindings
      .filter((binding) => binding.evaluation === "ON_FIRST_REFERENCE")
      .map((binding) => binding.targetBindingId),
  );
  bindings.forEach((binding, i) => {
    if (binding.evaluation === "ON_FIRST_REFERENCE" && binding.selector.kind !== "SELECT") {
      throw new DomainValidationError(
        `${path}.targetBindings[${i}].selector.kind`,
        `must be "SELECT" when evaluation is "ON_FIRST_REFERENCE", got "${binding.selector.kind}"`,
      );
    }
    // R-TGT-12: 回数ぶんの抽選を攻撃の前にまとめて行い、最初に選ばれた敵を攻撃前に決める。
    if (binding.evaluation === "ON_FIRST_REFERENCE" && binding.selector.sideWeights !== undefined) {
      throw new DomainValidationError(
        `${path}.targetBindings[${i}].selector.sideWeights`,
        'must not be used when evaluation is "ON_FIRST_REFERENCE" (R-TGT-12)',
      );
    }
    const base = binding.selector.base;
    if (base?.kind === "BINDING" && deferred.has(base.targetBindingId as TargetBindingId)) {
      throw new DomainValidationError(
        `${path}.targetBindings[${i}].selector.base`,
        `must not reference the ON_FIRST_REFERENCE binding "${base.targetBindingId}"`,
      );
    }
  });
}

/** `value`の内側に現れる`{kind: "BINDING", targetBindingId: id}`の数。 */
function countBindingReferences(value: unknown, id: TargetBindingId): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((total, child) => total + countBindingReferences(child, id), 0);
  }
  if (value === null || typeof value !== "object") {
    return 0;
  }
  const record = value as Record<string, unknown>;
  const self = record["kind"] === "BINDING" && record["targetBindingId"] === id ? 1 : 0;
  return Object.values(record).reduce<number>(
    (total, child) => total + countBindingReferences(child, id),
    self,
  );
}

/**
 * R-SKL-01: 遅れて評価するbindingは、トップレベルの`ACTION` stepの`target`からだけ
 * 参照できる。解決はそのstepの直前に行うため、条件・分岐の内側・別のbindingから
 * 先に参照されると未評価のまま読まれてしまう。
 */
function assertDeferredBindingsReferencedAsTopLevelTargets(
  bindings: readonly TargetBindingDefinition[],
  steps: readonly EffectStepDefinition[],
  path: string,
): void {
  for (const binding of bindings) {
    if (binding.evaluation !== "ON_FIRST_REFERENCE") {
      continue;
    }
    const id = binding.targetBindingId;
    const asTopLevelTarget = steps.filter(
      (step) =>
        step.kind === "ACTION" &&
        step.target.kind === "BINDING" &&
        step.target.targetBindingId === id,
    ).length;
    const anywhere =
      countBindingReferences(steps, id) +
      bindings.reduce((total, other) => total + countBindingReferences(other.selector, id), 0);
    if (anywhere !== asTopLevelTarget) {
      throw new DomainValidationError(
        `${path}.steps`,
        `ON_FIRST_REFERENCE binding "${id}" may only be referenced as the target of a top-level ACTION step`,
      );
    }
  }
}

// ---- EffectActionReference (within an ACTION step) ----

/**
 * R-SKL-06 #4a: このEffectActionを、適用先の対象が同じEffectSequence解決の中で
 * 先行して解決された`effectActionDefinitionIds`（DAMAGE）のいずれかから
 * 1ヒット以上命中を受けた場合だけ適用する。全ヒットを回避した対象には適用しない。
 *
 * stepを分けずにaction参照へ持たせるのは、同じACTION内の「対象ごとに
 * ダメージ→付与」という順序と元対象を保つためである（stepを分けると列・全体攻撃で
 * 全対象のダメージが先に解決され、付与の順序が変わる）。
 */
export type EffectActionHitCondition =
  | { readonly effectActionDefinitionIds: readonly EffectActionDefinitionId[] }
  | {
      /**
       * `TRIGGER_SKILL_USE`: このPSを発動させたスキル使用（契機イベントの`skillUseId`）が、
       * 適用先の対象へ1ヒット以上命中していた場合だけ適用する。PS自身が攻撃しない
       * 「自身が攻撃した後、その対象へ付与する」PSで、元のASの命中を参照するために使う
       * （PS自身が攻撃する場合は、元のASではなくそのPSのDAMAGEを
       * `effectActionDefinitionIds`で参照する）。
       */
      readonly scope: HitConditionScope;
    };

const HIT_CONDITION_SCOPES = ["TRIGGER_SKILL_USE"] as const;
export type HitConditionScope = (typeof HIT_CONDITION_SCOPES)[number];

export interface EffectActionReference {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly hitCondition?: EffectActionHitCondition;
  /** このDAMAGEが属する攻撃（`EffectSequence.attacks`）。敵味方へのDAMAGEでは必須、それ以外では指定できない。 */
  readonly attackKey?: AttackKey;
  /**
   * R-HIT-03: 同じ攻撃の中で同じ名前を指定した参照と、暗闇の判定結果を共有する。1つの効果を
   * 対象や威力の違いで複数の参照に分割した場合だけ指定する。省略した参照は独立に判定する。
   */
  readonly blindnessGroupKey?: BlindnessGroupKey;
}

export interface EffectActionReferenceInput {
  readonly effectActionDefinitionId: string;
  readonly hitCondition?: {
    readonly effectActionDefinitionIds?: readonly string[];
    readonly scope?: string;
  };
  readonly attackKey?: string;
  readonly blindnessGroupKey?: string;
}

const EFFECT_ACTION_REFERENCE_ALLOWED_KEYS = [
  "effectActionDefinitionId",
  "hitCondition",
  "attackKey",
  "blindnessGroupKey",
] as const;
const EFFECT_ACTION_HIT_CONDITION_ALLOWED_KEYS = ["effectActionDefinitionIds", "scope"] as const;

// ---- EffectStepDefinition ----

const EFFECT_STEP_KINDS = ["ACTION", "BRANCH", "RANDOM_BRANCH", "REPEAT"] as const;
const RANDOM_BRANCH_MODES = ["WEIGHTED_ONE", "INDEPENDENT"] as const;
export type RandomBranchMode = (typeof RANDOM_BRANCH_MODES)[number];

const EFFECT_STEP_ALLOWED_KEYS: Record<(typeof EFFECT_STEP_KINDS)[number], readonly string[]> = {
  ACTION: ["kind", "stepCondition", "targetCondition", "target", "actions"],
  BRANCH: ["kind", "condition", "thenSteps", "elseSteps"],
  RANDOM_BRANCH: ["kind", "mode", "branches"],
  REPEAT: ["kind", "count", "steps"],
};
const RANDOM_BRANCH_ALLOWED_KEYS = ["label", "weight", "probability", "steps"] as const;

export interface RandomBranch {
  readonly label?: string;
  readonly weight?: number;
  readonly probability?: number;
  readonly steps: readonly EffectStepDefinition[];
}

export interface RandomBranchInput {
  readonly label?: string;
  readonly weight?: number;
  readonly probability?: number;
  readonly steps: readonly EffectStepDefinitionInput[];
}

export type EffectStepDefinition =
  | {
      readonly kind: "ACTION";
      /**
       * R-SKL-06（CAP_EFFECT_STEP_CONDITION_SCOPE、Issue #230）: stepを丸ごと
       * skipするかどうかのgate。falseなら`EffectStepSkipped`となり、この
       * stepのどの対象にもLastResultを残さない。`TARGET_STATE`/
       * `TARGET_HAS_MARKER`は`targetCondition`専用のため許可しない。
       */
      readonly stepCondition: ConditionDefinition;
      /**
       * R-SKL-06/R-SKL-08（CAP_EFFECT_STEP_CONDITION_SCOPE、Issue #230）:
       * `target`が解決した対象ごとに個別評価するfilter。falseの対象だけを
       * `actions`適用から除外し、全対象falseなら対象0件の`SKIPPED`
       * LastResultになる（`EffectStepSkipped`にはならない）。
       */
      readonly targetCondition: ConditionDefinition;
      readonly target: TargetReference;
      readonly actions: readonly EffectActionReference[];
    }
  | {
      readonly kind: "BRANCH";
      readonly condition: ConditionDefinition;
      readonly thenSteps: readonly EffectStepDefinition[];
      readonly elseSteps: readonly EffectStepDefinition[];
    }
  | {
      readonly kind: "RANDOM_BRANCH";
      readonly mode: (typeof RANDOM_BRANCH_MODES)[number];
      readonly branches: readonly RandomBranch[];
    }
  | {
      readonly kind: "REPEAT";
      readonly count: number;
      readonly steps: readonly EffectStepDefinition[];
    };

export interface EffectStepDefinitionInput {
  readonly kind: string;
  readonly condition?: ConditionDefinitionInput;
  readonly stepCondition?: ConditionDefinitionInput;
  readonly targetCondition?: ConditionDefinitionInput;
  readonly target?: TargetReferenceInput;
  readonly actions?: readonly EffectActionReferenceInput[];
  readonly thenSteps?: readonly EffectStepDefinitionInput[];
  readonly elseSteps?: readonly EffectStepDefinitionInput[];
  readonly mode?: string;
  readonly branches?: readonly RandomBranchInput[];
  readonly count?: number;
  readonly steps?: readonly EffectStepDefinitionInput[];
}

function createReferencedAttackKey(
  value: string,
  path: string,
  attackKeys: ReadonlySet<string>,
): AttackKey {
  const attackKey = createAttackKey(value, path);
  if (!attackKeys.has(attackKey)) {
    throw new DomainValidationError(
      path,
      `attackKey "${attackKey}" is not declared in this EffectSequence's attacks`,
    );
  }
  return attackKey;
}

function createEffectActionReference(
  input: EffectActionReferenceInput,
  path: string,
  attackKeys: ReadonlySet<string>,
): EffectActionReference {
  assertKnownKeys(input, EFFECT_ACTION_REFERENCE_ALLOWED_KEYS, path);
  if (input.blindnessGroupKey !== undefined && input.attackKey === undefined) {
    throw new DomainValidationError(
      `${path}.blindnessGroupKey`,
      "requires attackKey, because blindness results are shared only within one attack",
    );
  }
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(
      input.effectActionDefinitionId,
      `${path}.effectActionDefinitionId`,
    ),
    ...(input.hitCondition !== undefined
      ? { hitCondition: createEffectActionHitCondition(input.hitCondition, `${path}.hitCondition`) }
      : {}),
    ...(input.attackKey !== undefined
      ? {
          attackKey: createReferencedAttackKey(input.attackKey, `${path}.attackKey`, attackKeys),
        }
      : {}),
    ...(input.blindnessGroupKey !== undefined
      ? {
          blindnessGroupKey: createBlindnessGroupKey(
            input.blindnessGroupKey,
            `${path}.blindnessGroupKey`,
          ),
        }
      : {}),
  };
}

function createEffectActionHitCondition(
  input: NonNullable<EffectActionReferenceInput["hitCondition"]>,
  path: string,
): EffectActionHitCondition {
  assertKnownKeys(input, EFFECT_ACTION_HIT_CONDITION_ALLOWED_KEYS, path);
  const ids = input.effectActionDefinitionIds;
  if (input.scope !== undefined) {
    if (ids !== undefined) {
      throw new DomainValidationError(
        path,
        "scope and effectActionDefinitionIds are mutually exclusive",
      );
    }
    assertEnumValue(input.scope, HIT_CONDITION_SCOPES, `${path}.scope`);
    return { scope: input.scope };
  }
  if (ids === undefined) {
    throw new DomainValidationError(
      `${path}.effectActionDefinitionIds`,
      "is required unless scope is given",
    );
  }
  assertNonEmptyArray(ids, `${path}.effectActionDefinitionIds`);
  return {
    effectActionDefinitionIds: ids.map((id, index) =>
      createEffectActionDefinitionId(id, `${path}.effectActionDefinitionIds[${index}]`),
    ),
  };
}

/**
 * 子step列を1段降下する唯一の経路。定義path（`<列のpath>[<index>]`）の組み立てが
 * ここだけに集まるため、BRANCHの`thenSteps`/`elseSteps`・RANDOM_BRANCHの
 * `branches[].steps`・REPEATの`steps`・EffectSequence直下の`steps`で表記がぶれない。
 */
function createEffectStepDefinitions(
  inputs: readonly EffectStepDefinitionInput[],
  path: string,
  scope: TargetBindingScope,
  attackKeys: ReadonlySet<string>,
): readonly EffectStepDefinition[] {
  return inputs.map((input, index) =>
    createEffectStepDefinition(input, `${path}[${index}]`, scope, attackKeys),
  );
}

export function createEffectStepDefinition(
  input: EffectStepDefinitionInput,
  path: string,
  scope: TargetBindingScope,
  attackKeys: ReadonlySet<string> = new Set(),
): EffectStepDefinition {
  assertEnumValue(input.kind, EFFECT_STEP_KINDS, `${path}.kind`);
  assertKnownKeys(input, EFFECT_STEP_ALLOWED_KEYS[input.kind], path);

  switch (input.kind) {
    case "ACTION": {
      if (input.target === undefined) {
        throw new DomainValidationError(`${path}.target`, "is required");
      }
      const actions = input.actions;
      if (actions === undefined) {
        throw new DomainValidationError(`${path}.actions`, "is required");
      }
      assertNonEmptyArray(actions, `${path}.actions`);
      const target = createTargetReference(input.target, `${path}.target`, scope);
      const stepCondition =
        input.stepCondition === undefined
          ? TRUE_CONDITION
          : createConditionDefinition(input.stepCondition, `${path}.stepCondition`, scope);
      assertConditionKindsWithin(stepCondition, STEP_CONDITION_KINDS, `${path}.stepCondition`);
      const targetCondition =
        input.targetCondition === undefined
          ? TRUE_CONDITION
          : createConditionDefinition(input.targetCondition, `${path}.targetCondition`, scope);
      assertConditionKindsWithin(
        targetCondition,
        TARGET_CONDITION_KINDS,
        `${path}.targetCondition`,
      );
      assertTargetConditionReferencesOwnTarget(targetCondition, target, `${path}.targetCondition`);
      return {
        kind: "ACTION",
        stepCondition,
        targetCondition,
        target,
        actions: actions.map((a, i) =>
          createEffectActionReference(a, `${path}.actions[${i}]`, attackKeys),
        ),
      };
    }
    case "BRANCH": {
      if (input.condition === undefined) {
        throw new DomainValidationError(`${path}.condition`, "is required");
      }
      if (input.thenSteps !== undefined) {
        assertArray(input.thenSteps, `${path}.thenSteps`);
      }
      if (input.elseSteps !== undefined) {
        assertArray(input.elseSteps, `${path}.elseSteps`);
      }
      const thenSteps = input.thenSteps ?? [];
      const elseSteps = input.elseSteps ?? [];
      return {
        kind: "BRANCH",
        condition: createConditionDefinition(input.condition, `${path}.condition`, scope),
        thenSteps: createEffectStepDefinitions(thenSteps, `${path}.thenSteps`, scope, attackKeys),
        elseSteps: createEffectStepDefinitions(elseSteps, `${path}.elseSteps`, scope, attackKeys),
      };
    }
    case "RANDOM_BRANCH": {
      const mode = input.mode;
      if (mode === undefined) {
        throw new DomainValidationError(`${path}.mode`, "is required");
      }
      assertEnumValue(mode, RANDOM_BRANCH_MODES, `${path}.mode`);
      const branches = input.branches;
      if (branches === undefined) {
        throw new DomainValidationError(`${path}.branches`, "is required");
      }
      assertNonEmptyArray(branches, `${path}.branches`);
      const createdBranches = branches.map((b, i) =>
        createRandomBranch(b, mode, `${path}.branches[${i}]`, scope, attackKeys),
      );
      // 個々のbranchの`weight: 0`はCatalog上有効
      // （常に不成立の分岐として許容する）が、WEIGHTED_ONE全体で1つも
      // `weight > 0`のbranchがないと、`selectWeightedBranch`が選択できる
      // branchを持たない。この構成を戦闘実行まで持ち越さず、Catalog解析時点で
      // 定義pathを添えて拒否する。
      if (mode === "WEIGHTED_ONE" && !createdBranches.some((b) => (b.weight ?? 0) > 0)) {
        throw new DomainValidationError(
          `${path}.branches`,
          "WEIGHTED_ONE requires at least one branch with weight > 0",
        );
      }
      return {
        kind: "RANDOM_BRANCH",
        mode,
        branches: createdBranches,
      };
    }
    case "REPEAT": {
      if (input.count === undefined) {
        throw new DomainValidationError(`${path}.count`, "is required");
      }
      assertInteger(input.count, `${path}.count`, { min: 1 });
      const steps = input.steps;
      assertNonEmptyArray(steps ?? [], `${path}.steps`);
      return {
        kind: "REPEAT",
        count: input.count,
        steps: createEffectStepDefinitions(steps ?? [], `${path}.steps`, scope, attackKeys),
      };
    }
  }
}

function createRandomBranch(
  input: RandomBranchInput,
  mode: (typeof RANDOM_BRANCH_MODES)[number],
  path: string,
  scope: TargetBindingScope,
  attackKeys: ReadonlySet<string>,
): RandomBranch {
  assertKnownKeys(input, RANDOM_BRANCH_ALLOWED_KEYS, path);
  // Branches may legitimately have no mechanical effect yet (`14_Catalog定義スキーマ.md` の
  // RANDOM_BRANCH例: 全枝が `steps: []`), so an empty array is valid here.
  assertArray(input.steps, `${path}.steps`);
  const steps = createEffectStepDefinitions(input.steps, `${path}.steps`, scope, attackKeys);

  const result: {
    label?: string;
    weight?: number;
    probability?: number;
    steps: readonly EffectStepDefinition[];
  } = {
    steps,
  };
  if (input.label !== undefined) {
    result.label = input.label;
  }

  if (mode === "WEIGHTED_ONE") {
    if (input.weight === undefined) {
      throw new DomainValidationError(`${path}.weight`, "is required when mode is WEIGHTED_ONE");
    }
    if (input.probability !== undefined) {
      throw new DomainValidationError(
        `${path}.probability`,
        "must not be set when mode is WEIGHTED_ONE (only valid when mode is INDEPENDENT)",
      );
    }
    assertFinite(input.weight, `${path}.weight`);
    if (input.weight < 0) {
      throw new DomainValidationError(`${path}.weight`, `must be >= 0, got ${input.weight}`);
    }
    result.weight = input.weight;
  } else {
    if (input.probability === undefined) {
      throw new DomainValidationError(
        `${path}.probability`,
        "is required when mode is INDEPENDENT",
      );
    }
    if (input.weight !== undefined) {
      throw new DomainValidationError(
        `${path}.weight`,
        "must not be set when mode is INDEPENDENT (only valid when mode is WEIGHTED_ONE)",
      );
    }
    assertFinite(input.probability, `${path}.probability`);
    if (input.probability < 0 || input.probability > 1) {
      throw new DomainValidationError(
        `${path}.probability`,
        `must be within [0, 1], got ${input.probability}`,
      );
    }
    result.probability = input.probability;
  }
  return result;
}

// ---- EffectSequence ----

export interface EffectSequence {
  readonly targetBindings: readonly TargetBindingDefinition[];
  /**
   * この効果列が行う攻撃。種別と起点を参照ごとに推定せず1回だけ宣言し、各DAMAGE参照が
   * `attackKey`で所属を示す。どのstepが実行されるかに依らず、攻撃の情報を先に参照できる。
   */
  readonly attacks?: readonly AttackDefinition[];
  readonly steps: readonly EffectStepDefinition[];
  /**
   * `05_ドメインモデル.md`「RuntimeCounter」`EffectSequence`スコープ（EFF-006、
   * Issue #212）。`EffectSequence`自身は状態を持たないため、この宣言が有効な
   * のは1回の解決（`SkillUseId`）の間だけ — 解決開始時に空から始まり、解決完了時に
   * 破棄・`RuntimeCounterReset`を発行する。`scope`は常に`EFFECT_SEQUENCE`
   * （他スコープはこの位置では意味を持たないため拒否する、`duration-definition.ts`
   * の`APPLIED_EFFECT`強制と同じ方針）。
   */
  readonly counterUpdates?: readonly RuntimeCounterUpdateDefinition[];
  /**
   * R-TGT-14: `true`なら、敵側ユニットの誘引に対象を引き付けられない。主な対象が使用者の味方で、
   * 相手への効果が付随するだけのスキルに宣言する（「味方を回復し、さらに敵全体へデバフ」）。
   * 主な対象がどちら側かは対象指定の並びから決められないため、定義ごとに明示する。
   */
  readonly ignoresAttraction?: true;
}

export interface EffectSequenceInput {
  readonly targetBindings?: readonly TargetBindingDefinitionInput[];
  readonly attacks?: readonly AttackDefinitionInput[];
  readonly steps: readonly EffectStepDefinitionInput[];
  readonly counterUpdates?: readonly RuntimeCounterUpdateDefinitionInput[];
  readonly ignoresAttraction?: boolean;
}

const EFFECT_SEQUENCE_ALLOWED_KEYS = [
  "targetBindings",
  "attacks",
  "steps",
  "counterUpdates",
  "ignoresAttraction",
] as const;

export interface CreateEffectSequenceOptions {
  /**
   * M7-016（Issue #270）: `steps`が空のEffectSequenceを許可する。
   * CHARGE開始側のトップレベルEffectSequenceだけが使う — `resolveChargeStart`は
   * 一つもstepを解決しないため、開始側は`targetBindings`（AS/EXの
   * `activationCondition`のスコープ、`catalog-integrity.ts`の
   * `validateActivationConditionReferences`）だけを持つ空sequenceになる。
   */
  readonly allowEmptySteps?: boolean;
}

export function createEffectSequence(
  input: EffectSequenceInput,
  path: string,
  options: CreateEffectSequenceOptions = {},
): EffectSequence {
  assertKnownKeys(input, EFFECT_SEQUENCE_ALLOWED_KEYS, path);
  if (input.targetBindings !== undefined) {
    assertArray(input.targetBindings, `${path}.targetBindings`);
  }
  const bindingInputs = input.targetBindings ?? [];
  bindingInputs.forEach((b, i) =>
    assertKnownKeys(b, TARGET_BINDING_ALLOWED_KEYS, `${path}.targetBindings[${i}]`),
  );

  const ids = bindingInputs.map((b, i) =>
    createTargetBindingId(b.targetBindingId, `${path}.targetBindings[${i}].targetBindingId`),
  );
  const seen = new Set<string>();
  for (const [i, id] of ids.entries()) {
    if (seen.has(id)) {
      throw new DomainValidationError(
        `${path}.targetBindings[${i}].targetBindingId`,
        `duplicate targetBindingId "${id}" within this EffectSequence`,
      );
    }
    seen.add(id);
  }
  const scope: TargetBindingScope = seen;

  const targetBindings: TargetBindingDefinition[] = bindingInputs.map((b, i) => {
    if (b.optional !== undefined) {
      assertBoolean(b.optional, `${path}.targetBindings[${i}].optional`);
    }
    return {
      targetBindingId: ids[i] as TargetBindingId,
      selector: createTargetSelectorDefinition(
        b.selector,
        `${path}.targetBindings[${i}].selector`,
        scope,
      ),
      ...(b.optional === undefined ? {} : { optional: b.optional }),
      ...(b.evaluation === undefined
        ? {}
        : {
            evaluation: requireTargetBindingEvaluation(
              b.evaluation,
              `${path}.targetBindings[${i}].evaluation`,
            ),
          }),
    };
  });
  assertDeferredBindingsAreLeaves(targetBindings, path);

  if (options.allowEmptySteps === true) {
    assertArray(input.steps, `${path}.steps`);
  } else {
    assertNonEmptyArray(input.steps, `${path}.steps`);
  }
  const attacks = createAttackDefinitions(input.attacks ?? [], `${path}.attacks`, scope);
  const steps = createEffectStepDefinitions(
    input.steps,
    `${path}.steps`,
    scope,
    new Set(attacks.map(({ attackKey }) => attackKey)),
  );
  assertDeferredBindingsReferencedAsTopLevelTargets(targetBindings, steps, path);

  if (input.ignoresAttraction !== undefined && input.ignoresAttraction !== true) {
    throw new DomainValidationError(
      `${path}.ignoresAttraction`,
      "must be true when present (omit it for skills that attraction can redirect)",
    );
  }

  if (input.counterUpdates !== undefined) {
    assertArray(input.counterUpdates, `${path}.counterUpdates`);
  }
  const counterUpdates = (input.counterUpdates ?? []).map((c, i) => {
    const update = createRuntimeCounterUpdateDefinition(c, `${path}.counterUpdates[${i}]`);
    if (update.scope !== "EFFECT_SEQUENCE") {
      throw new DomainValidationError(
        `${path}.counterUpdates[${i}].scope`,
        `must be "EFFECT_SEQUENCE" when declared on an EffectSequence, got "${update.scope}"`,
      );
    }
    // `resetScope`はこの位置では意味を持たない（選択の
    // 余地がない） — `EffectSequence`は状態を持たないため、このcounterは常に
    // このEffectSequence自身の解決終了時に破棄される（宣言された
    // resolutionScope終了時ではない）。Catalogが`resetScope: RESOLUTION_SCOPE`を
    // 受理すると、宣言と実際のライフサイクルが一致しない契約違反になるため
    // 明示的に拒否する（`14_Catalog定義スキーマ.md`「counterUpdates
    // （EffectSequenceスコープ、EFF-006）」）。
    if (update.resetScope !== undefined) {
      throw new DomainValidationError(
        `${path}.counterUpdates[${i}].resetScope`,
        "must not be declared on an EffectSequence (its counters always discard when this EffectSequence's own resolution ends, regardless of resetScope)",
      );
    }
    return update;
  });

  return {
    targetBindings,
    ...(attacks.length > 0 ? { attacks } : {}),
    steps,
    ...(counterUpdates.length > 0 ? { counterUpdates } : {}),
    ...(input.ignoresAttraction === true ? { ignoresAttraction: true } : {}),
  };
}
