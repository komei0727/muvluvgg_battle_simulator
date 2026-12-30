import type { RandomSource } from "../../ports/random-source.js";
import type { EventUnitRole } from "../../catalog/definitions/event-unit-role.js";
import { requireEventUnit } from "../targeting/trigger-event-payload.js";
import {
  collectBindingReferenceIds,
  previewTargetBindings,
  type PreviewedTargetSelection,
} from "../targeting/target-preview.js";
import { triggerPrimaryTargetId } from "../targeting/trigger-primary-target.js";
import { referencedMarkerStacks } from "../model/marker-holdings.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { collectStepTargets } from "./step-targets.js";
import { attractTriggerTargets } from "./trigger-target-attraction.js";
import {
  initialAttraction,
  newAttractionConsumption,
  UNDECIDED_ATTRACTION,
  type AttractionConsumption,
  type AttractionState,
} from "../targeting/attraction.js";
import type {
  ConfirmedAttackTargets,
  ConfirmedTargetBinding,
} from "../targeting/confirmed-targets.js";
import type { Side } from "../../shared/side.js";
import {
  createMemoryResolutionSource,
  probeTargets,
  requireSourceUnit,
  resolveTargetsWithStealthConsumption,
  type ResolutionSource,
  type StealthConsumption,
  type TargetSelectionDetail,
  type TriggerContext,
} from "../targeting/target-selection-policy.js";
import {
  conditionReferencesTargetSetCount,
  evaluateEffectStepCondition,
  type TargetSetResolver,
} from "./effect-step-condition-evaluator.js";
import type {
  EffectActionHitCondition,
  EffectActionReference,
  EffectSequence,
  EffectStepDefinition,
  TargetBindingDefinition,
} from "../../catalog/definitions/effect-sequence.js";
import {
  planAttacks,
  newlyConfirmedTargets,
  settlePlannedAttack,
  type AttackSelectionLookup,
  type PlannedAttack,
  type SideWeightedDraws,
} from "./planned-attack.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { DamageType } from "../../catalog/definitions/catalog-enums.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { containsAttack } from "../../catalog/definitions/attack-sequence.js";
import { collectEffectActionReferences } from "../../catalog/definitions/effect-step-walk.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type {
  AttackKey,
  EffectActionDefinitionId,
  TargetBindingId,
  UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { EffectInstanceId } from "../../shared/event-ids.js";
import type { LastEffectActionResult } from "./last-effect-action-result.js";

export interface ResolvedEffectApplication {
  readonly targetUnitId: BattleUnitId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly hitIndex: number;
  /** R-SKL-03: 使用者のマーカーを1つ消費して足したヒット（`DAMAGE.selfMarkerHits`）。計画には含まれず、解決の開始時に足す。 */
  readonly selfMarkerHit?: true;
}

/** R-SKL-06 #4: 1つの対象へ1つのEffectActionを適用する単位（複数ヒットを含みうる、R-SKL-03）。 */
export interface EffectActionApplication {
  readonly targetUnitId: BattleUnitId;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly hits: readonly ResolvedEffectApplication[];
  /**
   * R-ACTN-01 #2 (RES-002): the
   * `TargetSelectorDefinition.includeDefeated` that resolved this target.
   * `effect-action-group-resolver.ts` carries this per application so it can
   * decide whether an already-defeated target should still be skipped, or
   * whether an explicit selector override permits applying to it anyway.
   * A `SELF` reference (no selector involved) is always `false` - if the
   * actor itself were defeated, the actor-defeated interrupt check runs
   * before this decision is ever reached. `LAST_ACTION_TARGETS`/
   * `LAST_DAMAGED_TARGETS` (R-SKL-08) and `TRIGGER_SOURCE`/`TRIGGER_TARGET`
   * (RES-005/CAP_TRIGGER_CONTEXT) have no selector of their own either,
   * and default to `false` for the same reason.
   */
  readonly includeDefeated: boolean;
  /**
   * R-SKL-06 #4a: 参照元`EffectActionReference.hitCondition`。適用直前に、この対象が
   * 同じEffectSequence解決で参照先DAMAGEから1ヒット以上命中を受けたかを確かめる。
   */
  readonly hitCondition?: EffectActionHitCondition;
  /**
   * R-SKL-06 #4a／R-INT-02: `true`ならこの適用は計画時の`targetCondition`で除外していない。
   * 命中条件付きの適用は肩代わり・引き寄せで付与先が変わり得るため、`targetCondition`は
   * 解決側が適用直前に実際の付与先で評価する。
   */
  readonly deferredTargetCondition?: boolean;
  /** `attackKey`を持つDAMAGE参照。攻撃の開始と、参照を処理し終えた時点の判定に使う。 */
  readonly attackReference?: EffectActionReference;
  /**
   * R-INT-02（攻撃しない分岐）: 攻撃スキルのダメージを伴わない経路の効果を、使用者が保持する
   * 引き寄せで元の対象から`targetUnitId`へ向け直した場合の元の対象と原因効果。解決側は適用の
   * 直前に`DamageRedirected`（`reason: TARGET_REDIRECT`）を発行する。
   */
  readonly attackRedirectedFrom?: AttackRedirectOrigin;
}

/** R-INT-02（攻撃しない分岐）: 効果を向け直した元の対象と、向け直しを成立させた引き寄せ。 */
export interface AttackRedirectOrigin {
  readonly originalTargetUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
  readonly causeEffectActionDefinitionId: EffectActionDefinitionId;
}

/**
 * R-INT-02（攻撃しない分岐）: 元の対象に対して成立する引き寄せの向け直し先。成立しなければ
 * `undefined`。計画側（`resolveActionStepApplications`）は戦闘状態の介入を知らないため、
 * 解決側が使用者の保持する引き寄せから組み立てて渡す。
 */
export type AttackRedirectResolver = (
  target: BattleUnit,
) => { readonly destination: BattleUnit; readonly origin: AttackRedirectOrigin } | undefined;

/** R-SKL-06 #1〜#2: ACTION stepの条件評価結果と、満たされた場合の適用一覧（即時解決済み）。 */
export interface ActionStepPlan {
  readonly planKind: "ACTION_PLAN";
  readonly stepIndex: number;
  readonly stepKind: "ACTION";
  readonly conditionKind: ConditionDefinition["kind"];
  readonly satisfied: boolean;
  /**
   * R-SKL-08/Catalog preflight（`MISSING_PRECEDING_RESULT`）: `satisfied`が
   * `true`かつ`applications`が空（bindingが0対象に解決された場合）に、
   * `effect-action-group-resolver.ts`が「対象0件のSKIPPED結果」を合成する
   * ために必要な、定義順の元の`actions`。
   */
  readonly actions: readonly EffectActionReference[];
  /** `satisfied`が`false`の場合は空配列（stepをスキップし、実効果を持たない）。 */
  readonly applications: readonly EffectActionApplication[];
}

/**
 * R-SKL-07（Issue #217設計方針A）: `BRANCH`/`RANDOM_BRANCH`/`REPEAT`と、
 * `LAST_RESULT`/`LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS`を参照する
 * `ACTION`は、実際にその位置まで解決が進むまでcondition・対象を確定できない
 * ため、生の`EffectStepDefinition`のまま持ち越す。`effect-action-group-resolver.ts`
 * がこの定義を直接解釈しながら実行する（`resolvedBindings`を通じて`BINDING`
 * 参照を解決する）。この計画自体は副作用もPS/Memory連鎖もbranch選択も行わない
 * — 「まだ解決していない」という事実だけを表す。
 */
export interface DeferredStepPlan {
  readonly planKind: "DEFERRED";
  readonly stepIndex: number;
  readonly stepKind: EffectStepDefinition["kind"];
  readonly definition: EffectStepDefinition;
}

export type EffectStepPlan = ActionStepPlan | DeferredStepPlan;

/** R-SKL-01の`resolveTargets`結果に、選択元selectorの`includeDefeated`（R-ACTN-01 #2）を添えたもの。 */
export interface ResolvedBinding {
  readonly units: readonly BattleUnit[];
  readonly includeDefeated: boolean;
  /** 対象を決めたfallbackの段数。元のselectorで決まったなら省略する。 */
  readonly fallbackDepth?: number;
}

/**
 * R-SKL-08: 同じ解決スコープ内で直前に確定した`EffectAction`結果が持つ対象を、
 * `LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS` TargetReferenceが参照するために
 * 必要な文脈。`effect-action-group-resolver.ts`の`LastResultState`から、実際に
 * 適用が確定した対象idの一覧だけを渡す（未実行の結果は含まない）。
 */
export interface LastResultTargetContext {
  readonly allUnits: readonly BattleUnit[];
  readonly lastActionTargetUnitIds: readonly BattleUnitId[];
  readonly lastDamagedTargetUnitIds: readonly BattleUnitId[];
}

/** R-SKL-01: `EffectSequence`全体の解決計画。stepの定義順を保つ。 */
export interface EffectSequencePlan {
  readonly steps: readonly EffectStepPlan[];
  /** 全stepの対象を初出順に重複排除したもの（`TargetsSelected`/`ChargeReleased`のtargetUnitIds用）。 */
  readonly targetUnitIds: readonly BattleUnitId[];
  /**
   * R-SKL-01 #1で一度だけ評価した`targetBindings`。`DeferredStepPlan`が持つ
   * 生の定義中の`BINDING`参照を、`effect-action-group-resolver.ts`がJITで
   * 解決する際に再利用する（再評価はしない、R-SKL-01「binding の評価後に
   * 戦闘状態が変化しても、同じ sequence 内の当該 binding は再評価しない」）。
   */
  readonly resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>;
  /**
   * R-TGT-08「ステルス」（TGT-004、Issue #167）: `targetBindings`の解決中に
   * 第一優先対象として選ばれ、候補順の末尾へ移動されたStealth所持者
   * （`AppliedEffect.statusKind === "STEALTH"`、フェーズ2でMarkerStateベースから
   * 移行）。実際の失効・`EffectExpired`（reason:"CONSUMPTION"）発行は
   * `confirmTargetSelectionSteps`（`resolution/target-selection-recorder.ts`）が
   * `TargetsSelected`の記録に続けて行う — `EventRecorder`を持たないこの
   * 計画関数自身は`appliedEffects`を変更しない。
   */
  readonly stealthConsumptions: readonly StealthConsumption[];
  /**
   * R-TGT-14: このスキル使用での誘引の成否。消費は1回のスキル使用につき1回までなので、
   * 遅れて評価する束縛（`resolveDeferredBinding`）も同じ状態を引き継いで進める。
   * 手組みの計画では省略できる。
   */
  readonly attraction?: { state: AttractionState };
  /** R-TGT-14: 開始時の本確定で消費する誘引の1回分。 */
  readonly attractionConsumption?: AttractionConsumption;
  /**
   * R-TGT-14: 誘引で契機の相手を所持者へ読み替えた後の契機の文脈。以後の解決（条件・計算式・
   * 攻撃前観測を含む）は、呼び出し側が渡した文脈ではなくこれを使う。
   */
  readonly triggerContext?: TriggerContext;
  /** R-TGT-14: 所持者へ読み替えた、契機の本来の相手。 */
  readonly attractedTriggerUnitIds?: ReadonlySet<BattleUnitId>;
  /**
   * R-SKL-01: `evaluation: ON_FIRST_REFERENCE`のbindingのうち、まだ評価していないもの。
   * それを参照する最初のトップレベルstepの直前に`resolveDeferredBinding`が評価して
   * `resolvedBindings`へ加え、ここから外す。手組みの計画（遅延bindingを持たない）では省略できる。
   */
  readonly deferredBindings?: Map<TargetBindingId, TargetBindingDefinition>;
  /**
   * R-INT-02（攻撃しない分岐）: 攻撃スキルのうち、通る経路のどれにもダメージが無いACTION step
   * （`collectAttackRedirectSteps`）。手組みの計画では省略でき、その場合は向け直さない。
   */
  readonly attackRedirectSteps?: ReadonlySet<EffectStepDefinition>;
  /**
   * 攻撃（`EffectSequence.attacks`）ごとの種別・起点・確定対象。`resolvedBindings`の選択結果を
   * 参照するだけで選び直さず、遅れて評価する束縛の分は`resolveDeferredBinding`が追記する。
   * 効果の適用順やかばう・反射の結果では変わらない。手組みの計画では省略できる。
   */
  readonly attacks?: Map<AttackKey, PlannedAttack>;
  /** `attacks`の各参照が置かれた元のstep列。攻撃の完了判定で、参照の位置を引くために使う。 */
  readonly attackSteps?: readonly EffectStepDefinition[];
  /**
   * 束縛を確定させるたびに呼ぶ観測者。遅れて評価する束縛（`resolveDeferredBinding`）も
   * 確定した時点で同じ観測者へ渡す。観測は解決に影響しない。
   */
  readonly selectionObserver?: TargetBindingSelectionObserver;
}

/** 束縛1件を確定させた結果。 */
export interface TargetBindingSelection {
  readonly targetBindingId: TargetBindingId;
  readonly selected: readonly BattleUnit[];
  readonly detail: TargetSelectionDetail;
}

/**
 * 確定した束縛の選択を受け取る観測者。戦術演習のプレビューが、開始時に実際に選ばれた相手を
 * 後から計算し直さずに返すために使う。乱数・Stealthを消費しない仮解決（`probe`）では呼ばない。
 */
export type TargetBindingSelectionObserver = (selection: TargetBindingSelection) => void;

/**
 * R-INT-02（攻撃しない分岐）: 攻撃スキル（`containsAttack`）のACTION stepのうち、そのstepを通る
 * どの経路にもダメージが無いものを、条件評価も乱数消費も行わずに定義構造から集める。
 *
 * 攻撃スキルかどうかは実際に解決した効果ではなくスキル定義で決まるため（R-ATM-02／03）、
 * 攻撃しない分岐へ進んでも「攻撃される前」のかばうは発動し、その引き寄せはこの分岐の効果も
 * 向け直す。ダメージを伴う経路は従来どおりダメージのヒット単位で向け直す（R-INT-01／02）ため
 * 対象外にする — 同じ経路にダメージが1つでもあれば、そのstepは集めない。
 *
 * - 同じstep列の兄弟（分岐の全腕・繰り返しの中を含む）は同じ経路に乗る。
 * - `BRANCH`と`RANDOM_BRANCH`（`WEIGHTED_ONE`）の腕は互いに別経路。`INDEPENDENT`の腕は
 *   同時に通り得るため、他の腕のダメージも同じ経路に数える。
 * - `count`が2以上の`REPEAT`の中は、反復ごとに別の腕を通り得るため、中の全体を1つの経路とみなす。
 * - 対象が`SELF`のstepは使用者自身への効果であり、向け直さない。
 */
export function collectAttackRedirectSteps(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): ReadonlySet<EffectStepDefinition> {
  const known = attackRedirectStepsBySteps.get(steps);
  if (
    known !== undefined &&
    [...known.referenced].every(([id, definition]) => effectActions.get(id) === definition)
  ) {
    return known.collected;
  }
  const collected = computeAttackRedirectSteps(steps, effectActions);
  const referenced = new Map(
    collectEffectActionReferences(steps).map(({ effectActionDefinitionId }) => [
      effectActionDefinitionId,
      effectActions.get(effectActionDefinitionId),
    ]),
  );
  attackRedirectStepsBySteps.set(steps, { collected, referenced });
  return collected;
}

/**
 * step列ごとの結果。定義構造だけで決まるため使用のたびには求めず、参照先の効果定義が
 * 差し替わっていたときだけ求め直す（`sequenceContainsAttack`と同じ規則）。
 */
const attackRedirectStepsBySteps = new WeakMap<
  readonly EffectStepDefinition[],
  {
    readonly collected: ReadonlySet<EffectStepDefinition>;
    readonly referenced: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition | undefined>;
  }
>();

function computeAttackRedirectSteps(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): ReadonlySet<EffectStepDefinition> {
  const collected = new Set<EffectStepDefinition>();
  if (!containsAttack(steps, effectActions)) {
    return collected;
  }
  const visit = (list: readonly EffectStepDefinition[], attackOutside: boolean): void => {
    list.forEach((step, index) => {
      const onPath =
        attackOutside ||
        containsAttack(
          list.filter((_, siblingIndex) => siblingIndex !== index),
          effectActions,
        );
      switch (step.kind) {
        case "ACTION":
          if (!onPath && step.target.kind !== "SELF" && !containsAttack([step], effectActions)) {
            collected.add(step);
          }
          return;
        case "BRANCH":
          visit(step.thenSteps, onPath);
          visit(step.elseSteps, onPath);
          return;
        case "RANDOM_BRANCH":
          step.branches.forEach((branch, branchIndex) => {
            const siblingBranchAttack =
              step.mode === "INDEPENDENT" &&
              step.branches.some(
                (other, otherIndex) =>
                  otherIndex !== branchIndex && containsAttack(other.steps, effectActions),
              );
            visit(branch.steps, onPath || siblingBranchAttack);
          });
          return;
        case "REPEAT":
          // 2回以上の繰り返しでは、反復ごとに別の腕を通り得る（1回目に付与、2回目にダメージ）。
          // 中のどこかにダメージがあれば、中の全stepがダメージと同じ経路に乗る。
          visit(
            step.steps,
            onPath || (step.count >= 2 && containsAttack(step.steps, effectActions)),
          );
          return;
      }
    });
  };
  visit(steps, false);
  return collected;
}

function toResolvedBinding(
  units: readonly BattleUnit[],
  { includeDefeated }: TargetSelectorDefinition,
  fallbackDepth: number,
): ResolvedBinding {
  return { units, includeDefeated, ...(fallbackDepth > 0 ? { fallbackDepth } : {}) };
}

/** 1回の対象確定で新しく決まった分。以前に確定した束縛・起点・対象は含めない。 */
export interface TargetConfirmation {
  readonly targetUnitIds: readonly BattleUnitId[];
  readonly bindings: readonly ConfirmedTargetBinding[];
  readonly attacks: readonly ConfirmedAttackTargets[];
  readonly stealthConsumptions: readonly StealthConsumption[];
  readonly attractionConsumption?: AttractionConsumption;
}

function toConfirmedBinding(
  targetBindingId: TargetBindingId,
  { units, fallbackDepth }: ResolvedBinding,
): ConfirmedTargetBinding {
  return {
    targetBindingId,
    selectedTargetUnitIds: units.map((unit) => unit.battleUnitId),
    ...(fallbackDepth !== undefined ? { fallbackDepth } : {}),
  };
}

/** 解決開始時の本確定で決まった、計画全体の対象。 */
export function initialTargetConfirmation(plan: EffectSequencePlan): TargetConfirmation {
  return {
    targetUnitIds: plan.targetUnitIds,
    bindings: [...plan.resolvedBindings].map(([id, resolved]) => toConfirmedBinding(id, resolved)),
    attacks: [...(plan.attacks?.values() ?? [])].flatMap((attack) =>
      newlyConfirmedTargets(undefined, attack),
    ),
    stealthConsumptions: plan.stealthConsumptions,
    ...(plan.attractionConsumption !== undefined
      ? { attractionConsumption: plan.attractionConsumption }
      : {}),
  };
}

/**
 * R-SKL-01: 遅れて評価するbindingをその時点の盤面で評価し、`plan.resolvedBindings`へ
 * 固定して、新しく確定した分を返す。既に評価済み、または遅延bindingでなければ何もしない。
 * 記録と、発生したStealth（R-TGT-08）・誘引（R-TGT-14）の消費は呼び出し側が行う。
 */
export function resolveDeferredBinding(
  plan: EffectSequencePlan,
  targetBindingId: TargetBindingId,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  triggerContext?: TriggerContext,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  random?: RandomSource,
): TargetConfirmation | undefined {
  const binding = plan.deferredBindings?.get(targetBindingId);
  if (binding === undefined) {
    return undefined;
  }
  if (!(plan.resolvedBindings instanceof Map)) {
    throw new DomainValidationError(
      "plan.resolvedBindings",
      "must be the mutable Map built by resolveEffectSequence to hold deferred bindings",
    );
  }
  const resolvedBindings = plan.resolvedBindings as Map<TargetBindingId, ResolvedBinding>;
  const attractionBefore = plan.attraction?.state ?? UNDECIDED_ATTRACTION;
  const { units, stealthConsumption, attraction, selection } = resolveTargetsWithStealthConsumption(
    binding.selector,
    source,
    allUnits,
    new Map(Array.from(resolvedBindings.entries()).map(([id, resolved]) => [id, resolved.units])),
    triggerContext,
    unitDefinitions,
    undefined,
    random,
    attractionBefore,
  );
  if (plan.attraction !== undefined) {
    plan.attraction.state = attraction;
  }
  const attractionConsumption = newAttractionConsumption(attractionBefore, attraction);
  plan.selectionObserver?.({ targetBindingId, selected: units, detail: selection });
  const resolved = toResolvedBinding(units, binding.selector, selection.fallbackDepth);
  resolvedBindings.set(targetBindingId, resolved);
  const attacks: ConfirmedAttackTargets[] = [];
  plan.attacks?.forEach((attack, attackKey, planned) => {
    const settled = settlePlannedAttack(attack, (reference) =>
      reference.targetBindingId === targetBindingId ? resolved : undefined,
    );
    planned.set(attackKey, settled);
    attacks.push(...newlyConfirmedTargets(attack, settled));
  });
  plan.deferredBindings?.delete(targetBindingId);
  return {
    targetUnitIds: units.map((unit) => unit.battleUnitId),
    bindings: [toConfirmedBinding(targetBindingId, resolved)],
    attacks,
    stealthConsumptions: stealthConsumption === undefined ? [] : [stealthConsumption],
    ...(attractionConsumption !== undefined ? { attractionConsumption } : {}),
  };
}

/**
 * `triggerContext`はBattleUnitIdだけを持つ（stale
 * snapshot回避のため）。`allUnits`（呼び出し時点の最新roster）から都度
 * 引き直す。
 */
function findUnitById(allUnits: readonly BattleUnit[], id: BattleUnitId): BattleUnit | undefined {
  return allUnits.find((candidate) => candidate.battleUnitId === id);
}

export function resolveReference(
  reference: TargetReference,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  lastResultTargets?: LastResultTargetContext,
  triggerContext?: TriggerContext,
): ResolvedBinding {
  if (reference.kind === "SELF") {
    // R-MEM-04「対象参照の`SELF`は使用できない」: Memory由来の解決では使用者が
    // 存在しないため`requireSourceUnit`が拒否する。
    return {
      units: [requireSourceUnit(source, 'target reference kind "SELF"')],
      includeDefeated: false,
    };
  }
  if (reference.kind === "TRIGGER_SOURCE") {
    const unit =
      triggerContext?.triggerSourceUnitId !== undefined
        ? findUnitById(allUnits, triggerContext.triggerSourceUnitId)
        : undefined;
    if (unit === undefined) {
      throw new DomainValidationError(
        "target.kind",
        'kind "TRIGGER_SOURCE" requires a triggerContext.triggerSourceUnitId resolvable in allUnits (only available when a trigger event caused this resolution, RES-005/CAP_TRIGGER_CONTEXT)',
      );
    }
    return { units: [unit], includeDefeated: false };
  }
  if (reference.kind === "TRIGGER_TARGET") {
    if (triggerContext?.triggerTargetUnitIds === undefined) {
      throw new DomainValidationError(
        "target.kind",
        'kind "TRIGGER_TARGET" requires a triggerContext.triggerTargetUnitIds (only available when a trigger event caused this resolution, RES-005/CAP_TRIGGER_CONTEXT)',
      );
    }
    const units = triggerContext.triggerTargetUnitIds.map((id) => {
      const unit = findUnitById(allUnits, id);
      if (unit === undefined) {
        throw new DomainValidationError(
          "target.kind",
          `kind "TRIGGER_TARGET" referenced battleUnitId "${id}" that is not present in allUnits`,
        );
      }
      return unit;
    });
    return { units, includeDefeated: false };
  }
  if (reference.kind === "TRIGGER_TARGET_SINGLE") {
    // Issue #661/Q-CAT-EFF-24: `TRIGGER_TARGET`と同じ`triggerTargetUnitIds`を
    // 読むが、Catalog側（BRANCHの`condition`等）が「高々1体」の保証を得るため
    // ちょうど1件であることをここで検証する。呼び出し側（`counterUpdates`の
    // `trigger.eventType`が単一対象しか持たない`DamageApplied`等から
    // `RuntimeCounterChanged`を発行するskillの`triggers`）だけがこの種別を
    // 安全に使える — 複数体になりうる契機で使うとここで必ず例外になる。
    if (triggerContext?.triggerTargetUnitIds === undefined) {
      throw new DomainValidationError(
        "target.kind",
        'kind "TRIGGER_TARGET_SINGLE" requires a triggerContext.triggerTargetUnitIds (only available when a trigger event caused this resolution, RES-005/CAP_TRIGGER_CONTEXT)',
      );
    }
    if (triggerContext.triggerTargetUnitIds.length !== 1) {
      throw new DomainValidationError(
        "target.kind",
        `kind "TRIGGER_TARGET_SINGLE" requires exactly one triggerTargetUnitIds entry, got ${triggerContext.triggerTargetUnitIds.length} (Catalog-authoring error: this reference must only be used where the causing event structurally carries a single target)`,
      );
    }
    const [id] = triggerContext.triggerTargetUnitIds;
    const unit = findUnitById(allUnits, id!);
    if (unit === undefined) {
      throw new DomainValidationError(
        "target.kind",
        `kind "TRIGGER_TARGET_SINGLE" referenced battleUnitId "${id}" that is not present in allUnits`,
      );
    }
    return { units: [unit], includeDefeated: false };
  }
  if (reference.kind === "TRIGGER_UNIT") {
    const unit = requireEventUnit(
      triggerContext?.triggerEventPayload,
      reference.role as EventUnitRole,
      allUnits,
    );
    return { units: [unit], includeDefeated: false };
  }
  if (reference.kind === "TRIGGER_PRIMARY_TARGET") {
    if (triggerContext?.triggerProcessedTargetUnitIds === undefined) {
      throw new DomainValidationError(
        "target.kind",
        'kind "TRIGGER_PRIMARY_TARGET" requires a triggerContext.triggerProcessedTargetUnitIds (only available when an event of a skill use caused this resolution)',
      );
    }
    const owner = requireSourceUnit(source, 'target reference kind "TRIGGER_PRIMARY_TARGET"');
    const id = triggerPrimaryTargetId(
      triggerContext.triggerProcessedTargetUnitIds,
      owner.side,
      (unitId) => findUnitById(allUnits, unitId),
    );
    const unit = id === undefined ? undefined : findUnitById(allUnits, id);
    return { units: unit === undefined ? [] : [unit], includeDefeated: false };
  }
  if (reference.kind === "BINDING") {
    const resolved = resolvedBindings.get(reference.targetBindingId as TargetBindingId);
    if (resolved === undefined) {
      throw new DomainValidationError(
        "target.targetBindingId",
        `targetBindingId "${reference.targetBindingId}" was not resolved from targetBindings`,
      );
    }
    return resolved;
  }
  if (reference.kind === "LAST_ACTION_TARGETS" || reference.kind === "LAST_DAMAGED_TARGETS") {
    if (lastResultTargets === undefined) {
      throw new DomainValidationError(
        "target.kind",
        `kind "${reference.kind}" requires a LastResultTargetContext (only available once a preceding EffectAction result exists in this resolution scope)`,
      );
    }
    const ids =
      reference.kind === "LAST_ACTION_TARGETS"
        ? lastResultTargets.lastActionTargetUnitIds
        : lastResultTargets.lastDamagedTargetUnitIds;
    const units = ids.map((id) => {
      const unit = lastResultTargets.allUnits.find((candidate) => candidate.battleUnitId === id);
      if (unit === undefined) {
        throw new DomainValidationError(
          "target.kind",
          `kind "${reference.kind}" referenced battleUnitId "${id}" that is not present in allUnits`,
        );
      }
      return unit;
    });
    return { units, includeDefeated: false };
  }
  // R-TGT-09/CAP_TRIGGER_CONTEXT: every `TargetReferenceKind` is now handled
  // above (SELF/TRIGGER_SOURCE/TRIGGER_TARGET/TRIGGER_TARGET_SINGLE/TRIGGER_UNIT/BINDING/
  // LAST_ACTION_TARGETS/LAST_DAMAGED_TARGETS); the `never` assignment below
  // makes the compiler itself reject a silently-unhandled kind if
  // `TargetReferenceKind` ever grows a new member.
  const exhaustive: never = reference.kind;
  throw new DomainValidationError("target.kind", `unreachable kind "${String(exhaustive)}"`);
}

/**
 * R-SKL-03: DAMAGEのhitCountだけが複数ヒットを持つ。それ以外の種別は常に1ヒット。
 * `bonusHits`は対象ごとに、ヒット列を組み立てるこの時点（攻撃開始時点）の所持マーカー数で
 * 加算する — 同じ攻撃の途中でマーカー数が変わってもヒット数は変えない。
 */
function hitCountOf(
  effectActionDefinitionId: EffectActionDefinitionId,
  effectAction: EffectActionDefinition | undefined,
  target: BattleUnit,
): number {
  if (effectAction === undefined) {
    throw new DomainValidationError(
      "action.effectActionDefinitionId",
      `effectActionDefinitionId "${effectActionDefinitionId}" was not found in the given effectActions (Catalog preflight should already guarantee this reference exists)`,
    );
  }
  if (effectAction.kind !== "DAMAGE") {
    return 1;
  }
  const bonusHits = effectAction.payload.bonusHits;
  if (bonusHits === undefined) {
    return effectAction.payload.hitCount;
  }
  const stacks = referencedMarkerStacks(target.markers, bonusHits);
  return effectAction.payload.hitCount + Math.min(stacks * bonusHits.perStack, bonusHits.max);
}

/**
 * R-SKL-06 #3〜#4: 対象集合を取得し、対象順・actions定義順に`EffectActionApplication`を
 * 組み立てる。`lastResultTargets`（R-SKL-08）は`LAST_ACTION_TARGETS`/
 * `LAST_DAMAGED_TARGETS`を対象に持つ`ACTION`をJITで解決する場合にだけ必要。
 */
export function resolveActionStepApplications(
  step: Extract<EffectStepDefinition, { kind: "ACTION" }>,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  lastResultTargets?: LastResultTargetContext,
  triggerContext?: TriggerContext,
  /**
   * CAP_EFFECT_STEP_CONDITION（Issue #171 RES-004後半）: `step.condition`が
   * 自身の`target`を参照する`TARGET_STATE`/`TARGET_HAS_MARKER`を含む場合、
   * 呼び出し側（`resolveEffectSequence`/`effect-action-group-resolver.ts`の
   * `resolveRawStep`）が`buildEffectStepPerTargetFilter`で組み立てて渡す。
   * 対象ごとに個別評価し、falseの対象はこのstepの`actions`を適用しない
   * （R-SKL-06 #2の「stepを丸ごとスキップ」とは異なり、対象単位で除外する）。
   */
  perTargetFilter?: (target: BattleUnit) => boolean,
  /**
   * R-INT-02（攻撃しない分岐）: 元の対象を引き寄せ先へ置き換える。置き換えた対象で
   * `targetCondition`を評価し、適用もその対象へ組み立てる（実際の付与先で判定する規約）。
   */
  attackRedirect?: AttackRedirectResolver,
): readonly EffectActionApplication[] {
  const { units: resolvedTargets, includeDefeated } = resolveReference(
    step.target,
    resolvedBindings,
    source,
    allUnits,
    lastResultTargets,
    triggerContext,
  );
  const applications: EffectActionApplication[] = [];

  // R-SKL-02: 対象は束縛順に処理する。
  for (const original of resolvedTargets) {
    const redirect = attackRedirect?.(original);
    // 命中条件なしの効果は全て同じ適用先を向くため、元の対象ごとに1つの判定を共有する。
    let passes: boolean | undefined;
    // EffectStep ACTION: EffectActionDefinitionを定義順に適用する（05_ドメインモデル.md）。
    for (const actionRef of step.actions) {
      // R-INT-02（攻撃しない分岐）: 命中条件付きの適用は引き寄せで置き換えない。命中は元の
      // 対象で判定し、付与先は命中条件の規則（R-SKL-06 #4a）が決める — 置き換えると、契機の
      // 攻撃が元の対象に命中していても命中なしとして効果が消える。
      const actionRedirect = actionRef.hitCondition === undefined ? redirect : undefined;
      const target = actionRedirect?.destination ?? original;
      // R-SKL-06 #4a／R-INT-02: 命中条件付きの適用は付与先が肩代わり者へ変わり得るため、
      // ここでは除外せず、解決側が実際の付与先で`targetCondition`を評価する。
      const deferTargetCondition =
        perTargetFilter !== undefined && actionRef.hitCondition !== undefined;
      if (perTargetFilter !== undefined && !deferTargetCondition) {
        passes ??= perTargetFilter(target);
        if (!passes) {
          continue;
        }
      }
      const effectAction = effectActions.get(actionRef.effectActionDefinitionId);
      const hitCount = hitCountOf(actionRef.effectActionDefinitionId, effectAction, target);
      // R-SKL-03: 各ヒットを独立して定義順に処理する。
      const hits: ResolvedEffectApplication[] = [];
      for (let hitIndex = 1; hitIndex <= hitCount; hitIndex++) {
        hits.push({
          targetUnitId: target.battleUnitId,
          effectActionDefinitionId: actionRef.effectActionDefinitionId,
          hitIndex,
        });
      }
      applications.push({
        targetUnitId: target.battleUnitId,
        effectActionDefinitionId: actionRef.effectActionDefinitionId,
        includeDefeated,
        hits,
        ...(actionRef.hitCondition !== undefined ? { hitCondition: actionRef.hitCondition } : {}),
        ...(deferTargetCondition ? { deferredTargetCondition: true } : {}),
        ...(actionRef.attackKey !== undefined ? { attackReference: actionRef } : {}),
        ...(actionRedirect !== undefined ? { attackRedirectedFrom: actionRedirect.origin } : {}),
      });
    }
  }
  return applications;
}

/**
 * CAP_EFFECT_STEP_CONDITION_SCOPE（Issue #230、旧CAP_EFFECT_STEP_CONDITION
 * Issue #171 RES-004後半）: `step.targetCondition`が非TRUEの場合に
 * `resolveActionStepApplications`へ渡す`perTargetFilter`を組み立てる。
 * `resolveEffectSequence`（eager path）と`effect-action-group-resolver.ts`の
 * `resolveRawStep`（JIT path）の両方が、`step.targetCondition.kind !== "TRUE"`の
 * ときだけこれを呼ぶ（`TRUE`の場合は`perTargetFilter`自体を使わない）。
 */
/**
 * `resolvedBindings`（R-SKL-01: 一度だけ評価し、以後再評価しない対象「集合」の
 * 固定）が保持する`BattleUnit`は、そのbindingを解決した時点のスナップショット
 * であり、以後の先行stepやPS/Memory連鎖による状態変化（Marker・HP等）を
 * 反映しない。対象別条件は「集合」ではなく各対象の現在の"状態"を見る必要が
 * あるため、`allUnits`（呼び出し側が渡す最新の`box.units`）から同じ
 * `battleUnitId`を引き直す（見つからない場合のみ、defeatedで`allUnits`から
 * 除かれている等の想定外にフォールバックしてスナップショットを使う）。
 */
function refreshUnit(unit: BattleUnit, allUnits: readonly BattleUnit[]): BattleUnit {
  return allUnits.find((candidate) => candidate.battleUnitId === unit.battleUnitId) ?? unit;
}

/**
 * `TARGET_SET_COUNT`（CAP_EFFECT_STEP_SET_CONDITION、Issue #227 RES-004集合条件）
 * が任意の`TargetReference`を「対象ごと」ではなく「集合全体」として再解決する
 * ための`TargetSetResolver`を組み立てる。`refreshUnit`と同じ理由（`resolvedBindings`
 * のスナップショットではなく、呼び出し時点の最新`allUnits`を反映する）で
 * `buildEffectStepPerTargetFilter`の`resolveOtherReference`と同じ解決を行うが、
 * ACTION stepの対象ごと評価（`stepTarget`/`current`）を前提としない呼び出し
 * （BRANCHのcondition評価、または自身のtargetを参照しないACTIONのcondition
 * 評価）からも使えるよう独立した関数にする。
 */
export function buildTargetSetResolver(
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  lastResultTargets?: LastResultTargetContext,
  triggerContext?: TriggerContext,
): TargetSetResolver {
  return (reference) =>
    resolveReference(
      reference,
      resolvedBindings,
      source,
      allUnits,
      lastResultTargets,
      triggerContext,
    ).units.map((unit) => refreshUnit(unit, allUnits));
}

export function buildEffectStepPerTargetFilter(
  step: Extract<EffectStepDefinition, { kind: "ACTION" }>,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  lastResult?: LastEffectActionResult,
  lastResultTargets?: LastResultTargetContext,
  triggerContext?: TriggerContext,
): (target: BattleUnit) => boolean {
  const resolveTargetSet = buildTargetSetResolver(
    resolvedBindings,
    source,
    allUnits,
    lastResultTargets,
    triggerContext,
  );
  return (target) =>
    evaluateEffectStepCondition(
      step.targetCondition,
      lastResult,
      {
        stepTarget: step.target,
        current: refreshUnit(target, allUnits),
        resolveOtherReference: resolveTargetSet,
        unitDefinitions,
      },
      resolveTargetSet,
      unitDefinitions,
      triggerContext?.triggerEventPayload,
    );
}

/** R-SKL-08: conditionのどこかに`LAST_RESULT`が含まれるかどうか（AND/OR/NOTを再帰的に見る）。 */
function conditionReferencesLastResult(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    case "LAST_RESULT":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionReferencesLastResult(c));
    case "NOT":
      return conditionReferencesLastResult(condition.condition);
    default:
      return false;
  }
}

/**
 * CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（Issue #247 M7-001D）: conditionのどこかに
 * `EVENT_PAYLOAD`が含まれるかどうか（AND/OR/NOTを再帰的に見る）。トリガー
 * イベントのpayloadはこの関数の呼び出し元（`resolveEffectSequence`の
 * planning-time評価ループ）に渡っていないため、`LAST_RESULT`/`TARGET_SET_COUNT`
 * と同じ理由でDeferredへ回す必要がある。
 */
function conditionReferencesEventPayload(condition: ConditionDefinition): boolean {
  switch (condition.kind) {
    // R-SKL-08: 契機スキル使用のダメージ合計（`TRIGGER_SKILL_USE_DAMAGE`）もplanning-time
    // 評価ループへは渡らないため、実行がその位置まで進んだ時点で評価する。
    case "EVENT_PAYLOAD":
    case "TRIGGER_SKILL_USE_DAMAGE":
      return true;
    case "AND":
    case "OR":
      return condition.conditions.some((c) => conditionReferencesEventPayload(c));
    case "NOT":
      return conditionReferencesEventPayload(condition.condition);
    default:
      return false;
  }
}

/**
 * Issue #217設計方針A: この`ACTION`stepが、対象・conditionを今すぐ（`targetBindings`
 * 評価直後の時点で）確定できるかどうか。`LAST_RESULT`/`LAST_ACTION_TARGETS`/
 * `LAST_DAMAGED_TARGETS`は、実際に解決がその位置まで進んではじめて値を持つ
 * ため、これらを参照する`ACTION`は`BRANCH`/`RANDOM_BRANCH`/`REPEAT`と同様に
 * `DeferredStepPlan`へ回す。`EVENT_PAYLOAD`（CAP_TRIGGER_PAYLOAD_IN_RESOLUTION、
 * Issue #247 M7-001D）も同じ理由でDeferredへ回す — トリガーイベントのpayloadは
 * この関数のplanning-time評価ループには渡っておらず、実行が`effect-action-
 * group-resolver.ts`の`resolveRawStep`まで進んだ時点でだけ`context.
 * triggerEventPayload`から参照できる。
 */
function isEagerActionStep(
  step: EffectStepDefinition,
  deferredBindingIds: ReadonlySet<TargetBindingId>,
): step is Extract<EffectStepDefinition, { kind: "ACTION" }> {
  return (
    step.kind === "ACTION" &&
    // R-SKL-01: 遅れて評価するbindingを対象に持つstepは、そのbindingを直前に評価する
    // JIT解決へ回す。
    !(
      step.target.kind === "BINDING" &&
      deferredBindingIds.has(step.target.targetBindingId as TargetBindingId)
    ) &&
    !conditionReferencesLastResult(step.stepCondition) &&
    !conditionReferencesEventPayload(step.stepCondition) &&
    step.target.kind !== "LAST_ACTION_TARGETS" &&
    step.target.kind !== "LAST_DAMAGED_TARGETS" &&
    // CAP_EFFECT_STEP_CONDITION_SCOPE（Issue #230、旧CAP_EFFECT_STEP_CONDITION
    // Issue #171 RES-004後半）: `targetCondition`が非TRUEの場合、その結果は
    // 先行stepやEffectStepStarting由来のPS/Memory連鎖がMarker・HP・リソース等を
    // 変更した後の状態に依存しうる。planning時点（どのstepも未実行）で確定
    // させると、そうした変更を一切反映できないため、`LAST_RESULT`と同様に
    // DeferredStepPlanへ回し、実行がその位置まで進んだ時点でJITに評価する
    // （`effect-action-group-resolver.ts`の`resolveRawStep`）。`targetCondition`は
    // 常にこのstep自身の`target`だけを参照する（Catalog構築時に
    // `assertTargetConditionReferencesOwnTarget`が保証する）ため、以前の
    // `conditionReferencesStepTarget`のような動的な参照先判定はもう不要。
    step.targetCondition.kind === "TRUE" &&
    // CAP_EFFECT_STEP_SET_CONDITION（Issue #227 RES-004集合条件）: 同じ理由で、
    // TARGET_SET_COUNTを含むstepConditionも対象集合の最新状態（先行stepやPS/Memory
    // 連鎖後の生存数など）に依存しうるため、planning時点では確定させない。
    !conditionReferencesTargetSetCount(step.stepCondition)
  );
}

function collectStructuralCandidateTargetUnitIdsForList(
  steps: readonly EffectStepDefinition[],
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
): readonly BattleUnitId[] {
  return steps.flatMap((step) =>
    collectStructuralCandidateTargetUnitIds(step, resolvedBindings, source),
  );
}

/**
 * Issue #217設計方針A: `DeferredStepPlan`となったstep（自身、またはその内側）が
 * 参照し得る対象idを、条件評価や乱数消費を一切行わずに構造だけから列挙する
 * （`TargetsSelected`/`SkillUseStarting`が解決前に`targetUnitIds`を公開できる
 * ようにするための候補集合であり、実際に適用される対象と一致するとは限らない）。
 * `LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS`は計画時点では未確定のため、
 * 何も寄与しない。
 */
function collectStructuralCandidateTargetUnitIds(
  definition: EffectStepDefinition,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
): readonly BattleUnitId[] {
  switch (definition.kind) {
    case "ACTION": {
      if (definition.target.kind === "SELF") {
        return [requireSourceUnit(source, 'target reference kind "SELF"').battleUnitId];
      }
      if (definition.target.kind === "BINDING") {
        const resolved = resolvedBindings.get(definition.target.targetBindingId as TargetBindingId);
        return resolved === undefined ? [] : resolved.units.map((unit) => unit.battleUnitId);
      }
      return [];
    }
    case "BRANCH":
      return [
        ...collectStructuralCandidateTargetUnitIdsForList(
          definition.thenSteps,
          resolvedBindings,
          source,
        ),
        ...collectStructuralCandidateTargetUnitIdsForList(
          definition.elseSteps,
          resolvedBindings,
          source,
        ),
      ];
    case "RANDOM_BRANCH":
      return definition.branches.flatMap((branch) =>
        collectStructuralCandidateTargetUnitIdsForList(branch.steps, resolvedBindings, source),
      );
    case "REPEAT":
      return collectStructuralCandidateTargetUnitIdsForList(
        definition.steps,
        resolvedBindings,
        source,
      );
  }
}

/**
 * 攻撃の対象参照が、いま選び直さずに読めるか。遅れて評価する束縛はその時点まで、契機の参照は
 * 契機の情報が無い解決（予備選出）では未確定になる。
 */
function isAttackSelectionSettled(
  reference: TargetReference,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  triggerContext: TriggerContext | undefined,
): boolean {
  switch (reference.kind) {
    case "BINDING":
      return resolvedBindings.has(reference.targetBindingId as TargetBindingId);
    case "TRIGGER_SOURCE":
      return triggerContext?.triggerSourceUnitId !== undefined;
    case "TRIGGER_TARGET":
    case "TRIGGER_TARGET_SINGLE":
    case "TRIGGER_PRIMARY_TARGET":
      return triggerContext?.triggerTargetUnitIds !== undefined;
    case "TRIGGER_UNIT":
      return triggerContext?.triggerEventPayload !== undefined;
    default:
      return false;
  }
}

/**
 * `SkillResolutionService` (`05_ドメインモデル.md`)。R-SKL-01（targetBindings→
 * stepsの定義順評価、conditionによるstep単位のskip）、R-SKL-02（複数対象の定義順
 * 処理）、R-SKL-03（複数ヒットの定義順処理）、R-SKL-06（ACTION stepのcondition
 * 評価・対象取得・action定義順適用の計画）を、実際のダメージ計算やPS/Memory連鎖
 * なしで解決する。`BRANCH`/`RANDOM_BRANCH`/`REPEAT`（R-SKL-07）と`LAST_RESULT`/
 * `LAST_*_TARGETS`に依存する`ACTION`（R-SKL-08）は`DeferredStepPlan`として
 * 生の定義のまま持ち越し、`effect-action-group-resolver.ts`が実行時にJITで
 * 解決する（Issue #217: 実行状態を二重に解釈しないための唯一の情報源）。
 * ダメージ適用自体、およびstep/action単位のイベント発行とPS即時連鎖は
 * 呼び出し側が担う。参照先が`effectActions`に存在しないEffectActionDefinitionIdは、
 * Catalog preflightの不変条件違反として例外を投げる（1ヒット成功として扱わない）。
 */
function resolveEffectSequence(
  sequence: EffectSequence,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  originalTriggerContext?: TriggerContext,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  random?: RandomSource,
  activationCondition?: ConditionDefinition,
  probe = false,
  selectionObserver?: TargetBindingSelectionObserver,
): EffectSequencePlan {
  const conditionOnlyBindingIds = collectConditionOnlyBindingIds(
    sequence,
    effectActions,
    activationCondition,
  );
  // R-TGT-14: 契機の相手を基準にする範囲も所持者へ移るよう、束縛より先に決める。
  const beforeAttraction = initialAttraction(sequence);
  const attracted = attractTriggerTargets(
    sequence,
    source,
    allUnits,
    originalTriggerContext,
    unitDefinitions,
    beforeAttraction,
  );
  const { triggerContext } = attracted;
  let attractionState = attracted.attraction;
  // R-SKL-01 #1: targetBindingsを定義順に一度だけ評価する。
  // R-TGT-09/10: `base: BINDING`が同じsequence内の先行bindingを参照できるよう、
  // ここまでに解決済みのbindingを`resolveTargetsWithStealthConsumption`へ渡しながら1件ずつ確定する。
  // 同じStealth所持者を複数のbindingが第一優先対象に選ぶ場合、
  // R-TGT-10の定義順評価と「第一優先対象になった時点で消費」（R-TGT-08 #2）に従い、
  // 最初に検出したbindingでのみ移動・消費が成立するよう、検出済みの`effectInstanceId`を
  // 後続bindingの評価へ引き継ぐ。
  const resolvedBindings = new Map<TargetBindingId, ResolvedBinding>();
  const resolvedBindingUnits = new Map<TargetBindingId, readonly BattleUnit[]>();
  const stealthConsumptions: StealthConsumption[] = [];
  const consumedStealthEffectInstanceIds = new Set<EffectInstanceId>();
  const deferredBindings = new Map<TargetBindingId, TargetBindingDefinition>();
  for (const binding of sequence.targetBindings) {
    if (binding.evaluation === "ON_FIRST_REFERENCE") {
      deferredBindings.set(binding.targetBindingId, binding);
      continue;
    }
    // 仮解決（`probe`）は乱数（R-TGT-11）もStealth（R-TGT-08）も誘引（R-TGT-14）も消費しない。
    const { units, stealthConsumption, attraction, selection } = probe
      ? {
          ...probeTargets(
            binding.selector,
            source,
            allUnits,
            resolvedBindingUnits,
            triggerContext,
            unitDefinitions,
            attractionState,
          ),
          stealthConsumption: undefined,
          selection: undefined,
        }
      : resolveTargetsWithStealthConsumption(
          binding.selector,
          source,
          allUnits,
          resolvedBindingUnits,
          triggerContext,
          unitDefinitions,
          consumedStealthEffectInstanceIds,
          random,
          attractionState,
        );
    if (selection !== undefined) {
      selectionObserver?.({
        targetBindingId: binding.targetBindingId,
        selected: units,
        detail: selection,
      });
    }
    // R-TGT-08: 条件からしか参照されない束縛（敵数カウント等）は効果の対象を決めないため、
    // 第一優先対象のステルスも誘引も消費しない。行動選択の判定（消費しない解決）とも一致する。
    if (!conditionOnlyBindingIds.has(binding.targetBindingId)) {
      attractionState = attraction;
      if (stealthConsumption !== undefined) {
        stealthConsumptions.push(stealthConsumption);
        consumedStealthEffectInstanceIds.add(stealthConsumption.effectInstanceId);
      }
    }
    resolvedBindingUnits.set(binding.targetBindingId, units);
    resolvedBindings.set(
      binding.targetBindingId,
      toResolvedBinding(units, binding.selector, selection?.fallbackDepth ?? 0),
    );
  }

  const steps: EffectStepPlan[] = [];
  const targetUnitIds: BattleUnitId[] = [];
  const seenTargetUnitIds = new Set<BattleUnitId>();
  const addTargetUnitId = (id: BattleUnitId): void => {
    if (!seenTargetUnitIds.has(id)) {
      seenTargetUnitIds.add(id);
      targetUnitIds.push(id);
    }
  };

  // R-SKL-01 #2: stepsを定義順に解決する。
  const deferredBindingIds: ReadonlySet<TargetBindingId> = new Set(deferredBindings.keys());
  sequence.steps.forEach((step, stepIndex) => {
    if (!isEagerActionStep(step, deferredBindingIds)) {
      for (const id of collectStructuralCandidateTargetUnitIds(step, resolvedBindings, source)) {
        addTargetUnitId(id);
      }
      steps.push({ planKind: "DEFERRED", stepIndex, stepKind: step.kind, definition: step });
      return;
    }

    // R-SKL-06 #1〜#2: stepConditionを評価し、falseならstep全体をスキップする。
    // `isEagerActionStep`がtargetCondition非TRUEを既に除外している
    // ため、ここへ到達するstepConditionは常にstep全体で一度だけ評価してよい
    // （対象ごとの評価はJIT解決側`effect-action-group-resolver.ts`の
    // `resolveRawStep`が担う）。
    const satisfied = evaluateEffectStepCondition(step.stepCondition);
    if (!satisfied) {
      steps.push({
        planKind: "ACTION_PLAN",
        stepIndex,
        stepKind: "ACTION",
        conditionKind: step.stepCondition.kind,
        satisfied: false,
        actions: step.actions,
        applications: [],
      });
      return;
    }
    const applications = resolveActionStepApplications(
      step,
      resolvedBindings,
      source,
      allUnits,
      effectActions,
      undefined,
      triggerContext,
    );
    for (const application of applications) {
      addTargetUnitId(application.targetUnitId);
    }
    steps.push({
      planKind: "ACTION_PLAN",
      stepIndex,
      stepKind: "ACTION",
      conditionKind: step.stepCondition.kind,
      satisfied: true,
      actions: step.actions,
      applications,
    });
  });

  const attractionConsumption = probe
    ? undefined
    : newAttractionConsumption(beforeAttraction, attractionState);
  const lookup: AttackSelectionLookup = (reference) =>
    isAttackSelectionSettled(reference, resolvedBindings, triggerContext)
      ? resolveReference(reference, resolvedBindings, source, allUnits, undefined, triggerContext)
      : undefined;

  return {
    steps,
    targetUnitIds,
    attacks: planAttacks(
      sequence.attacks ?? [],
      sequence.steps,
      lookup,
      sideWeightedDrawsOf(sequence.targetBindings, resolvedBindingUnits, source),
    ),
    attackSteps: sequence.steps,
    resolvedBindings,
    stealthConsumptions,
    attraction: { state: attractionState },
    ...(attractionConsumption !== undefined ? { attractionConsumption } : {}),
    ...(triggerContext !== undefined ? { triggerContext } : {}),
    ...(attracted.replacedUnitIds.size > 0
      ? { attractedTriggerUnitIds: attracted.replacedUnitIds }
      : {}),
    deferredBindings,
    attackRedirectSteps: collectAttackRedirectSteps(sequence.steps, effectActions),
    ...(selectionObserver !== undefined && !probe ? { selectionObserver } : {}),
  };
}

/** R-TGT-12: 陣営を重みで選ぶ抽選の束縛。無ければ`undefined`。 */
function sideWeightedDrawsOf(
  bindings: readonly TargetBindingDefinition[],
  resolved: ReadonlyMap<TargetBindingId, readonly BattleUnit[]>,
  source: ResolutionSource,
): SideWeightedDraws | undefined {
  const drawn = bindings.filter(({ selector }) => selector.sideWeights !== undefined);
  return drawn.length === 0
    ? undefined
    : {
        targetBindingIds: new Set(drawn.map(({ targetBindingId }) => targetBindingId)),
        firstEnemyUnitId: drawn
          .flatMap(({ targetBindingId }) => resolved.get(targetBindingId) ?? [])
          .find((unit) => unit.side !== source.side)?.battleUnitId,
      };
}

/** テスト・呼び出し側がstep構造を無視して、旧来のヒット単位の平坦な順序だけを見たい場合に使う。 */
export function flattenEffectSequencePlan(
  plan: EffectSequencePlan,
): readonly ResolvedEffectApplication[] {
  const result: ResolvedEffectApplication[] = [];
  for (const step of plan.steps) {
    if (step.planKind !== "ACTION_PLAN") {
      continue;
    }
    for (const application of step.applications) {
      result.push(...application.hits);
    }
  }
  return result;
}

/** R-ATM-03: 攻撃前観測（`UnitBeingAttacked`）を1件発行する対象と、その対象へ向き得るダメージ型の集合。 */
export interface PreAttackObservation {
  readonly targetUnitId: BattleUnitId;
  /** `EVENT_PAYLOAD field: "damageType"`が別名として参照する集合（R-ATM-03 #7）。初出順。 */
  readonly damageTypes: readonly DamageType[];
}

/**
 * R-ATM-03 #2〜#3: `DAMAGE`を適用しうるstepの対象参照を、条件評価も乱数消費も
 * 行わずに構造だけから走査して観測対象を決める（`collectDamageTargetedBindingIds`
 * と同型の静的走査）。
 *
 * - 走査順は`steps`の定義順（`BRANCH`は`thenSteps`→`elseSteps`、`RANDOM_BRANCH`は
 *   branch定義順、`REPEAT`は`steps`定義順）で、各stepでは対象参照が解決した束縛順。
 * - 同じ対象は初出でだけ観測を発行するが、`damageTypes`は後続stepの分も同じ
 *   エントリへ足し込む（「その対象へ向き得る全DAMAGE定義の`damageType`の集合」）。
 * - `LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS`は前段フェーズでは未確定であり、
 *   R-ATM-03 #6が観測対象から明示的に除外する。
 * - `TRIGGER_SOURCE`/`TRIGGER_TARGET`は`triggerContext`がある場合にだけ解決する
 *   （無い経路ではその参照が実行時にも解決できないため、静的走査では寄与しない）。
 */
export function collectPreAttackObservations(
  steps: readonly EffectStepDefinition[],
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  triggerContext?: TriggerContext,
): readonly PreAttackObservation[] {
  const order: BattleUnitId[] = [];
  const damageTypesByTarget = new Map<BattleUnitId, DamageType[]>();

  const visit = (list: readonly EffectStepDefinition[]): void => {
    for (const step of list) {
      switch (step.kind) {
        case "ACTION": {
          const damageTypes = step.actions
            .map((action) => effectActions.get(action.effectActionDefinitionId))
            .filter(
              (definition): definition is Extract<EffectActionDefinition, { kind: "DAMAGE" }> =>
                definition?.kind === "DAMAGE",
            )
            .map((definition) => definition.payload.damageType);
          if (damageTypes.length === 0) {
            break;
          }
          for (const unitId of resolveObservableTargetUnitIds(
            step.target,
            resolvedBindings,
            source,
            allUnits,
            triggerContext,
          )) {
            let collected = damageTypesByTarget.get(unitId);
            if (collected === undefined) {
              collected = [];
              damageTypesByTarget.set(unitId, collected);
              order.push(unitId);
            }
            for (const damageType of damageTypes) {
              if (!collected.includes(damageType)) {
                collected.push(damageType);
              }
            }
          }
          break;
        }
        case "BRANCH":
          visit(step.thenSteps);
          visit(step.elseSteps);
          break;
        case "RANDOM_BRANCH":
          for (const branch of step.branches) {
            visit(branch.steps);
          }
          break;
        case "REPEAT":
          visit(step.steps);
          break;
      }
    }
  };
  visit(steps);

  return order.map((targetUnitId) => ({
    targetUnitId,
    damageTypes: damageTypesByTarget.get(targetUnitId)!,
  }));
}

/**
 * R-ATM-03 #2: 前段フェーズ時点で解決できる対象参照（`BINDING`・`SELF`・
 * `TRIGGER_SOURCE`／`TRIGGER_TARGET`）だけをユニットidへ解決する。それ以外
 * （`LAST_*_TARGETS`）は空を返す。
 */
function resolveObservableTargetUnitIds(
  reference: TargetReference,
  resolvedBindings: ReadonlyMap<TargetBindingId, ResolvedBinding>,
  source: ResolutionSource,
  allUnits: readonly BattleUnit[],
  triggerContext: TriggerContext | undefined,
): readonly BattleUnitId[] {
  if (reference.kind === "LAST_ACTION_TARGETS" || reference.kind === "LAST_DAMAGED_TARGETS") {
    return [];
  }
  if (reference.kind === "TRIGGER_SOURCE" && triggerContext?.triggerSourceUnitId === undefined) {
    return [];
  }
  if (reference.kind === "TRIGGER_TARGET" && triggerContext?.triggerTargetUnitIds === undefined) {
    return [];
  }
  if (reference.kind === "TRIGGER_UNIT" && triggerContext?.triggerEventPayload === undefined) {
    return [];
  }
  if (
    reference.kind === "TRIGGER_PRIMARY_TARGET" &&
    triggerContext?.triggerProcessedTargetUnitIds === undefined
  ) {
    return [];
  }
  return resolveReference(
    reference,
    resolvedBindings,
    source,
    allUnits,
    undefined,
    triggerContext,
  ).units.map((unit) => unit.battleUnitId);
}

/** `ACTION` stepの対象と、そのstepが適用する効果のpayloadが参照する束縛（分岐・反復の内側を含む）。 */
function collectStepTargetingBindingIds(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  collected: Set<TargetBindingId>,
): void {
  for (const step of steps) {
    switch (step.kind) {
      case "ACTION":
        if (step.target.kind === "BINDING") {
          collected.add(step.target.targetBindingId as TargetBindingId);
        }
        for (const action of step.actions) {
          collectBindingReferenceIds(
            effectActions.get(action.effectActionDefinitionId)?.payload,
            collected,
          );
        }
        break;
      case "BRANCH":
        collectStepTargetingBindingIds(step.thenSteps, effectActions, collected);
        collectStepTargetingBindingIds(step.elseSteps, effectActions, collected);
        break;
      case "RANDOM_BRANCH":
        for (const branch of step.branches) {
          collectStepTargetingBindingIds(branch.steps, effectActions, collected);
        }
        break;
      case "REPEAT":
        collectStepTargetingBindingIds(step.steps, effectActions, collected);
        break;
    }
  }
}

/**
 * R-TGT-08: 条件（`activationCondition`・stepの各条件）からだけ参照され、効果の対象を
 * 決めない束縛。対象を決める束縛とは、`ACTION` stepの対象・効果payloadの参照先と、
 * それらのselectorが`base`・`EXCLUDE_RESOLVED_UNIT`・`fallback`で推移的に参照する束縛。
 * どこからも参照されない束縛は従来どおり扱う（ここには含めない）。
 */
function collectConditionOnlyBindingIds(
  sequence: EffectSequence,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  activationCondition: ConditionDefinition | undefined,
): ReadonlySet<TargetBindingId> {
  const targeting = new Set<TargetBindingId>();
  collectStepTargetingBindingIds(sequence.steps, effectActions, targeting);
  const selectorById = new Map(
    sequence.targetBindings.map((binding) => [binding.targetBindingId, binding.selector]),
  );
  const pending = [...targeting];
  while (pending.length > 0) {
    const selector = selectorById.get(pending.pop()!);
    if (selector === undefined) {
      continue;
    }
    const referenced = new Set<TargetBindingId>();
    collectBindingReferenceIds(selector, referenced);
    for (const id of referenced) {
      if (!targeting.has(id)) {
        targeting.add(id);
        pending.push(id);
      }
    }
  }
  const referenced = new Set<TargetBindingId>();
  collectBindingReferenceIds(sequence.steps, referenced);
  collectBindingReferenceIds(activationCondition, referenced);
  return new Set([...referenced].filter((id) => !targeting.has(id)));
}

/**
 * R-CFS-01（DMG-009、Issue #193）: この`EffectSequence`のうち、`DAMAGE`
 * EffectActionを適用する`ACTION` stepが対象に指定するTargetBindingのidを、
 * `BRANCH`/`RANDOM_BRANCH`/`REPEAT`の内側まで再帰的に集める。
 *
 * 「攻撃の対象だけを振り替える」というRuleの限定を、実行時ではなく定義構造だけ
 * から静的に決めるための集合である（`collectStructuralCandidateTargetUnitIds`と
 * 同じ「条件評価も乱数消費も行わない構造走査」）。DeferredなstepのbindingでもJIT
 * 解決時には同じ`resolvedBindings`を引くため、binding評価より前のこの時点で
 * 決め切れる。
 */
function collectDamageTargetedBindingIds(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  collected: Set<TargetBindingId>,
): void {
  for (const step of steps) {
    switch (step.kind) {
      case "ACTION": {
        if (step.target.kind !== "BINDING") {
          break;
        }
        const targetsDamage = step.actions.some(
          (action) => effectActions.get(action.effectActionDefinitionId)?.kind === "DAMAGE",
        );
        if (targetsDamage) {
          collected.add(step.target.targetBindingId as TargetBindingId);
        }
        break;
      }
      case "BRANCH":
        collectDamageTargetedBindingIds(step.thenSteps, effectActions, collected);
        collectDamageTargetedBindingIds(step.elseSteps, effectActions, collected);
        break;
      case "RANDOM_BRANCH":
        for (const branch of step.branches) {
          collectDamageTargetedBindingIds(branch.steps, effectActions, collected);
        }
        break;
      case "REPEAT":
        collectDamageTargetedBindingIds(step.steps, effectActions, collected);
        break;
    }
  }
}

/**
 * R-CFS-01「`TargetSelector.side`を反転（`ALLY`↔`ENEMY`）して評価する」「`fallback`
 * selectorも再帰的に反転する」「`side`を持たないselectorは反転しない」。
 */
function invertSelectorSide(selector: TargetSelectorDefinition): TargetSelectorDefinition {
  const invertedFallback =
    selector.fallback === undefined ? undefined : invertSelectorSide(selector.fallback);
  // `TargetSelectorDefinition.side`はCatalogの`Side`（`catalog-enums.ts`）であり、
  // `domain/shared/side.ts`の実行時`Side`と違って`ALL`（両陣営）を含む。
  // R-CFS-01が定める反転は`ALLY`↔`ENEMY`だけなので、
  // `ALL`はそのまま残す — `ALL`は既に両陣営を覆っており「逆陣営」も自分自身に
  // なるためで、`ALLY`へ倒すと本来の全ユニット対象が味方だけへ狭まってしまう。
  if (selector.side !== "ALLY" && selector.side !== "ENEMY") {
    return invertedFallback === undefined ? selector : { ...selector, fallback: invertedFallback };
  }
  return {
    ...selector,
    side: selector.side === "ALLY" ? "ENEMY" : "ALLY",
    ...(invertedFallback !== undefined ? { fallback: invertedFallback } : {}),
  };
}

/** R-CFS-01: 使用者が混乱を保持しているか（`R-STS-*`の`activeStatusEffect`と同じ「`statusKind`で直接scanする」パターン）。 */
function isConfused(actor: BattleUnit): boolean {
  return actor.appliedEffects.some((effect) => effect.statusKind === "CONFUSION");
}

/**
 * 1つのselectorが `base` として指す TargetBinding のidを、`fallback` ツリーまで
 * 降りて集める。`invertSelectorSide` は `fallback` を再帰的に反転するため、base の
 * 追随も同じ深さまで及ばないと、fallbackへ降りた瞬間に基準だけが元の陣営に残る。
 */
function collectDerivedBaseBindingIds(
  selector: TargetSelectorDefinition,
  collected: Set<TargetBindingId>,
): void {
  if (selector.kind === "BINDING_DERIVED") {
    const base = selector.base as TargetReference;
    if (base.kind === "BINDING") {
      collected.add(base.targetBindingId as TargetBindingId);
    }
  }
  if (selector.fallback !== undefined) {
    collectDerivedBaseBindingIds(selector.fallback, collected);
  }
}

/**
 * R-CFS-01「反転する selector が `kind: BINDING_DERIVED` で `base` が別の
 * TargetBinding を指す場合、その base binding の selector も同じ規則で再帰的に
 * 反転する」: 反転対象の集合を `base` 参照に沿って推移的に閉じる。
 *
 * `area`（`SAME_ROW_AS_BASE`等）は基準ユニットと**同じ陣営**の候補だけを採る
 * （`target-selection-policy.ts`の`u.side === base.side`）。base を元の陣営に
 * 残すと反転後の候補が常に0件になり、そのASは一切ダメージを与えなくなる。
 *
 * 既に集合へ入ったidは再訪しないため、定義が相互参照していても停止する。
 */
function closeOverDerivedBases(
  bindings: readonly TargetBindingDefinition[],
  seed: ReadonlySet<TargetBindingId>,
): ReadonlySet<TargetBindingId> {
  const selectorById = new Map(
    bindings.map((binding) => [binding.targetBindingId, binding.selector]),
  );
  const closed = new Set<TargetBindingId>(seed);
  const pending = [...seed];
  while (pending.length > 0) {
    const selector = selectorById.get(pending.pop()!);
    if (selector === undefined) {
      continue;
    }
    const bases = new Set<TargetBindingId>();
    collectDerivedBaseBindingIds(selector, bases);
    for (const baseBindingId of bases) {
      if (!closed.has(baseBindingId)) {
        closed.add(baseBindingId);
        pending.push(baseBindingId);
      }
    }
  }
  return closed;
}

/**
 * R-CFS-01: 混乱を保持するユニットがASを使用する場合に限り、`DAMAGE`が対象に
 * 取るTargetBinding（と、それが `BINDING_DERIVED` で辿る `base` binding）の
 * selectorだけを反転した`EffectSequence`へ差し替える。それ以外は元の定義を
 * そのまま返す（オブジェクトの同一性も保つ）。
 *
 * 反転はここ（binding評価の入口）で一度だけ行う — R-SKL-01 #1が「binding は
 * sequence 開始時に一度だけ評価する」と定める以上、対象集合の確定より後に
 * 混乱の有無を見ても遅く、逆にstepごとに見ると同じbindingが二つの陣営を指しうる。
 */
function applyConfusionTargetRedirect(
  sequence: EffectSequence,
  skill: SkillDefinition,
  actor: BattleUnit,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): EffectSequence {
  if (skill.skillType !== "AS" || !isConfused(actor)) {
    return sequence;
  }
  const damageBindingIds = new Set<TargetBindingId>();
  collectDamageTargetedBindingIds(sequence.steps, effectActions, damageBindingIds);
  if (damageBindingIds.size === 0) {
    return sequence;
  }
  // 起点だけに使う束縛も、攻撃と同じ陣営から選ばなければ元の対象が攻撃対象から外れる。
  for (const { origin } of sequence.attacks ?? []) {
    if ("targetBindingId" in origin) {
      damageBindingIds.add(origin.targetBindingId);
    }
  }
  const invertedBindingIds = closeOverDerivedBases(sequence.targetBindings, damageBindingIds);
  return {
    ...sequence,
    targetBindings: sequence.targetBindings.map((binding) =>
      invertedBindingIds.has(binding.targetBindingId)
        ? { ...binding, selector: invertSelectorSide(binding.selector) }
        : binding,
    ),
  };
}

export function resolveSkillOrder(
  skill: SkillDefinition,
  actor: BattleUnit,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  triggerContext?: TriggerContext,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  random?: RandomSource,
  selectionObserver?: TargetBindingSelectionObserver,
): EffectSequencePlan {
  if (skill.resolution.kind !== "IMMEDIATE") {
    throw new DomainValidationError(
      "skill.resolution.kind",
      `kind "${skill.resolution.kind}" is not supported by this basic SkillResolutionService (charge start/release is handled separately, see resolveChargeReleaseOrder)`,
    );
  }
  return resolveEffectSequence(
    applyConfusionTargetRedirect(skill.resolution, skill, actor, effectActions),
    actor,
    allUnits,
    effectActions,
    triggerContext,
    unitDefinitions,
    random,
    skill.activationCondition,
    false,
    selectionObserver,
  );
}

/** 予備選出の結果。 */
export interface SkillTargetPreview {
  /** 対象の全員と順序が分かる指定の対象だけを、stepの定義順に重複を除いて並べたもの。 */
  readonly targetUnitIds: readonly BattleUnitId[];
  /** stepが対象にする指定ごとの結果（初出順）。 */
  readonly selections: readonly PreviewedTargetSelection[];
}

/**
 * R-ATM-02 #1「予備選出」: `SkillUseStarting`（チャージ解放では`ChargeReleased`も）に載せる対象を、
 * 本確定と同じ規則のまま副作用なしに求める（乱数・ステルス・誘引を消費しない）。実際の対象は使用前の
 * 連鎖を経た盤面で`resolveSkillOrder`／`resolveChargeReleaseOrder`が確定する。
 */
export function previewSkillTargets(
  skill: SkillDefinition,
  actor: BattleUnit,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
): SkillTargetPreview {
  const { resolution } = skill;
  const isRelease = resolution.kind === "CHARGE";
  const sequence = applyConfusionTargetRedirect(
    isRelease ? resolution.chargeRelease : resolution,
    skill,
    actor,
    effectActions,
  );
  const bindings = previewTargetBindings(
    sequence.targetBindings,
    actor,
    allUnits,
    unitDefinitions,
    collectConditionOnlyBindingIds(
      sequence,
      effectActions,
      isRelease ? undefined : skill.activationCondition,
    ),
    initialAttraction(sequence),
  );
  const deferredBindingIds = new Set(
    sequence.targetBindings
      .filter((binding) => binding.evaluation === "ON_FIRST_REFERENCE")
      .map((binding) => binding.targetBindingId),
  );
  const selections = new Map<TargetBindingId | undefined, PreviewedTargetSelection>();
  for (const step of sequence.steps) {
    // 開始前に不成立と分かるstepの対象は含めない（本確定の計画と同じ）。
    if (
      isEagerActionStep(step, deferredBindingIds) &&
      !evaluateEffectStepCondition(step.stepCondition)
    ) {
      continue;
    }
    for (const target of collectStepTargets(step)) {
      if (target.kind === "SELF") {
        selections.set(undefined, { status: "PREVIEW", targetUnitIds: [actor.battleUnitId] });
      } else if (target.kind === "BINDING") {
        const targetBindingId = target.targetBindingId as TargetBindingId;
        const preview = bindings.get(targetBindingId);
        if (preview !== undefined) {
          selections.set(targetBindingId, { ...preview, targetBindingId });
        }
      }
    }
  }
  const listed = [...selections.values()];
  return {
    targetUnitIds: [
      ...new Set(
        listed.flatMap((entry) => (entry.status === "PREVIEW" ? entry.targetUnitIds : [])),
      ),
    ],
    selections: listed,
  };
}

/**
 * R-MEM-04「Memory の `EffectSequence` はスキルと同じく `R-SKL-01` から
 * `R-SKL-08` に従って解決する。ただし使用者はMemoryを指定した陣営を source side
 * とし、対象参照の `SELF` は使用できない」: `resolveSkillOrder`と同じ
 * `resolveEffectSequence`を、使用者BattleUnitの代わりに`side`だけを持つ発生源
 * （{@link MemoryResolutionSource}）で呼び出す。`SELF`対象参照や使用者からの
 * 距離順など、具体的な使用者を要求する構成は`requireSourceUnit`が明確に拒否する。
 */
export function resolveMemoryEffectSequenceOrder(
  sequence: EffectSequence,
  side: Side,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  triggerContext?: TriggerContext,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  random?: RandomSource,
  selectionObserver?: TargetBindingSelectionObserver,
): EffectSequencePlan {
  return resolveEffectSequence(
    sequence,
    createMemoryResolutionSource(side),
    allUnits,
    effectActions,
    triggerContext,
    unitDefinitions,
    random,
    undefined,
    false,
    selectionObserver,
  );
}

/**
 * R-SKL-05: チャージ効果発動時、`SkillResolutionDefinition`の`chargeRelease`
 * EffectSequence（CHARGE開始時の`steps`とは独立）を、`resolveSkillOrder`と
 * 同じ定義順解決（R-SKL-01〜03、R-SKL-06〜08の基本形）で処理する。チャージ解放は
 * 行動中の発動のため`triggerContext`は常に不要（RES-005/CAP_TRIGGER_CONTEXT対象外）。
 */
export function resolveChargeReleaseOrder(
  skill: SkillDefinition,
  actor: BattleUnit,
  allUnits: readonly BattleUnit[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  random?: RandomSource,
): EffectSequencePlan {
  if (skill.resolution.kind !== "CHARGE") {
    throw new DomainValidationError(
      "skill.resolution.kind",
      `kind "${skill.resolution.kind}" has no chargeRelease sequence (only CHARGE skills do)`,
    );
  }
  return resolveEffectSequence(
    // R-CFS-01: ASのチャージ解放は同じASの攻撃であるため、即時解決と同じく反転する。
    applyConfusionTargetRedirect(skill.resolution.chargeRelease, skill, actor, effectActions),
    actor,
    allUnits,
    effectActions,
    undefined,
    unitDefinitions,
    random,
  );
}
