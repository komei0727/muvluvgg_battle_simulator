import { subAttributePayload } from "./attribute-affinity-policy.js";
import { calculateDamage } from "./damage-calculator.js";
import { guardedDamage } from "./defensive-intervention-policy.js";
import { resolveDamageImmunity } from "./damage-immunity-policy.js";
import { composeDamageModifiers } from "./damage-modifier-policy.js";
import { resolveThresholdDamageReduction } from "./threshold-damage-reduction-policy.js";
import { attenuateAdditionalDamage, damageResultsFor } from "../skill/formula-evaluator.js";
import type { DamageEventContext, DamageStep } from "./damage-event-context.js";
import {
  consumeAndExpire,
  consumeConditionMetDamageModifiers,
  driveRemovalSteps,
  findUnit,
  revalidateHit,
  unitForCalculation,
} from "./damage-hit-chain.js";
import { observeHitSteps } from "./damage-hit-observation.js";
import { resolveDefensiveInterventionsSteps } from "./damage-defensive-intervention.js";
import {
  applyConfirmedDamageSteps,
  type ConfirmedDamageApplication,
} from "./damage-hit-point-application.js";
import {
  allocateDamageLinks,
  applyLinkedDamageSteps,
  applyReflectedDamageSteps,
} from "./damage-propagation.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import type { AccuracyMode, DamageType } from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { FormulaDefinition } from "../../catalog/definitions/formula-definition.js";
import type { RandomSource } from "../../ports/random-source.js";
import type { BattleUnitId } from "../../shared/ids.js";

/** R-DMG-10: 追加ダメージの会心倍率は、誰の会心ダメージにもよらず150%に固定する。 */
const ADDITIONAL_DAMAGE_CRITICAL_BONUS = 0.5;

/** ヒットの適用後に、そのヒットが適用された対象へ効果を1つ付与する処理。 */
export type AdditionalAttackOnHitGrant = (
  targetUnitId: BattleUnitId,
  attackerUnitId: BattleUnitId,
  units: readonly BattleUnit[],
  parentEventId: DomainEventId,
) => ReturnType<NonNullable<DamageEventContext["grantFollowUpOnHitEffect"]>>;

/** 追加ダメージ1ヒット分の解決素材。呼び出し側ごとに変わる差分だけを持つ。 */
export interface AdditionalAttackHitSpec {
  /** ヒット観測・イベントの帰属先。 */
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  /** 元のDAMAGE EffectActionのヒット番号とは別系列の、追加ダメージ列の中での通し番号。 */
  readonly hitIndex: number;
  readonly damageType: DamageType;
  readonly accuracyMode: AccuracyMode;
  /** 元の攻撃がこの対象へ会心を当てたか。追加ダメージは独自に抽選しない。 */
  readonly critical: boolean;
  /** 減衰後の基本ダメージになるFormula。所持者・対象の最新状態から求める。 */
  readonly damageFormula: (attacker: BattleUnit, target: BattleUnit) => FormulaDefinition;
  /** `SUBUNIT_ADDITIONAL_DAMAGE`が参照する、付与者の付与時攻撃力。 */
  readonly subUnitProviderAttack?: number;
  /** ヒットの適用後に定義順で行う付与。 */
  readonly onHitGrants?: readonly AdditionalAttackOnHitGrant[];
}

/**
 * R-DMG-10: 付与時に確定した値（付与者の付与時の攻撃力 × 倍率）から基本ダメージを求める
 * Formula。効果の`magnitude`へその値を焼き込む追撃・攻撃時追加攻撃が使う。
 */
export function grantedDamageFormula(granted: number): AdditionalAttackHitSpec["damageFormula"] {
  return (attacker, target) => ({
    kind: "CONSTANT",
    value: attenuateAdditionalDamage(
      granted,
      attacker.combatStats.attack,
      target.combatStats.defense,
    ),
  });
}

/**
 * R-DMG-10: 元の攻撃に「ダメージを追加する」1ヒットを解決する。サブユニット（R-SUB-02）・
 * 追撃（R-FUP-01）・攻撃時追加攻撃（R-DMG-06）が共有する唯一の経路であり、いつ・何回・
 * どの対象へ加えるかだけが呼び出し側で異なる。ダメージは次の式になる。
 *
 * > 基本ダメージ × 所持者の属性相性 × 所持者の与ダメージ補正 × 対象の被ダメージ補正 ×
 * > 会心時1.5
 *
 * 観測列（`observeHitSteps`）・防御介入・ガード・閾値付き軽減・ダメージ無効・シールド吸収・
 * リンク・反射・PS/Memory連鎖は通常ヒットと同じ経路を通る。通常ヒットと違うのは次の点。
 *
 * - 基本ダメージは付与時に確定した値から求め、通常の防御力減衰（R-DMG-01）を行わない
 * - 会心は抽選せず、元の攻撃のその対象への会心に従う（乱数非消費）。所持者の会心不可
 *   （R-CRT-03 #1）は`resolveEffectiveCriticalMode`の畳み込みで優先される
 * - スキル威力の項を持たないため、スキル威力補正（R-DMG-08）は掛からない
 * - 貫通を持たない（Catalogスキーマにも対応する項が無い）
 * - 凍結解除・増幅（R-STS-03）と混乱（R-CFS-02）を適用せず、別の追加ダメージも誘発しない
 *   （同じ攻撃の中で二重に数えない）
 */
export function* applyOneAdditionalAttackHitSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  random: RandomSource,
  attackerUnitId: BattleUnitId,
  targetUnitId: BattleUnitId,
  spec: AdditionalAttackHitSpec,
  parentEventId: DomainEventId,
): Generator<DamageStep, ConfirmedDamageApplication, readonly BattleUnit[] | undefined> {
  const profile = {
    effectActionDefinitionId: spec.effectActionDefinitionId,
    hitIndex: spec.hitIndex,
    damageType: spec.damageType,
    accuracyMode: spec.accuracyMode,
    criticalMode: spec.critical ? ("GUARANTEED" as const) : ("PREVENTED" as const),
    fixedCriticalDamageBonus: ADDITIONAL_DAMAGE_CRITICAL_BONUS,
    piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
  };
  const observation = yield* observeHitSteps(
    context,
    working,
    random,
    attackerUnitId,
    targetUnitId,
    profile,
    parentEventId,
  );
  if (observation.kind !== "CONFIRMED") {
    return { kind: observation.kind, lastEventId: observation.lastEventId };
  }
  // R-INT-01: `DamageWillBeApplied`を発行する1ヒットである以上、防御介入の評価点を通常
  // ヒットと分けない。
  const intervention = yield* resolveDefensiveInterventionsSteps(
    context,
    working,
    attackerUnitId,
    targetUnitId,
    {
      effectActionDefinitionId: profile.effectActionDefinitionId,
      hitIndex: profile.hitIndex,
      damageType: profile.damageType,
    },
    observation.lastEventId,
  );
  if (intervention.kind !== "RESOLVED") {
    return { kind: intervention.kind, lastEventId: intervention.lastEventId };
  }
  // R-EFF-07: 元の攻撃に加わるダメージであり、通常ヒットと同じ有効効果で計算する。
  const attacker = unitForCalculation(
    context,
    findUnit(working, attackerUnitId, "attacker.battleUnitId"),
  );
  const target = unitForCalculation(
    context,
    findUnit(working, intervention.defenderUnitId, "hits[].targetUnitId"),
  );

  const formulaContext = {
    skillSource: attacker,
    target,
    allUnits: Array.from(working.values()),
    ...(context.exercise !== undefined ? { exercise: context.exercise } : {}),
    ...(spec.subUnitProviderAttack !== undefined
      ? { subUnitProviderAttack: spec.subUnitProviderAttack }
      : {}),
    lastResults: damageResultsFor(
      context.damageResults,
      attackerUnitId,
      context.skillUseId,
      context.triggerSkillUseId,
    ),
  };
  // R-DMG-04: 攻撃開始時のHP割合で判定する条件は、元の攻撃と同じ開始時の値で判定する。
  const damageModifierMultipliers = composeDamageModifiers({
    attacker,
    defender: target,
    damageType: profile.damageType,
    damageReductionIgnoreRate: profile.piercing.damageReductionIgnoreRate,
    attackStartHitPoints: context.attackStartHitPoints,
    skillUseId: context.skillUseId,
  });
  const rawDamageResult = calculateDamage({
    attackerAttack: attacker.combatStats.attack,
    attackerAttribute: attacker.attribute,
    attackerAffinityBonus: attacker.combatStats.affinityBonus,
    ...(attacker.subAttribute === undefined ? {} : { attackerSubAttribute: attacker.subAttribute }),
    attackerSubAffinityBonus: attacker.combatStats.subAffinityBonus,
    defenderDefense: target.combatStats.defense,
    defenderAttribute: target.attribute,
    defenseIgnoreRate: profile.piercing.defenseIgnoreRate,
    // `SKILL_POWER`以外のFormulaは評価結果そのものが基礎ダメージになる（R-DMG-01）。
    skillPowerFormula: spec.damageFormula(attacker, target),
    damageModifiers: [],
    criticalMultiplier: observation.critical.multiplier,
    outgoingDamageMultiplier: damageModifierMultipliers.outgoingMultiplier,
    incomingDamageMultiplier: damageModifierMultipliers.incomingMultiplier,
    formulaContext,
    // R-CFS-02（DMG-009）: 混乱は「ASのDAMAGE EffectAction」だけに働くため適用しない。
  });
  // R-INT-02第2項・R-DMG-09: 肩代わりの軽減率と自身へのガードは最終切り捨ての前に掛ける
  // （Q-DMG-01）。
  const guarded = guardedDamage(
    rawDamageResult.preTruncationDamage,
    intervention.guardRate,
    damageModifierMultipliers.guardRatio,
  );
  const preTruncationDamage = guarded.preTruncationDamage;
  const truncatedDamage = Math.max(1, guarded.flooredDamage);
  // R-DMG-07: 閾値付き被ダメージ軽減も乗る（適用範囲はR-DMG-04と同じ）。
  const thresholdReduction = resolveThresholdDamageReduction({
    attackStartHitPoints: context.attackStartHitPoints,
    attacker,
    defender: target,
    damageType: profile.damageType,
    incomingDamage: truncatedDamage,
    damageReductionIgnoreRate: profile.piercing.damageReductionIgnoreRate,
    formulaContext,
  });
  const thresholdReducedDamage = Math.max(
    1,
    Math.floor(truncatedDamage * thresholdReduction.multiplier),
  );
  // R-DMG-02 #2: ダメージ無効は軽減後の値を判定素材とし、成立すれば最低1より優先して最終結果を0にする。
  const damageImmunity = resolveDamageImmunity(target, thresholdReducedDamage, formulaContext);
  const finalDamage = damageImmunity.nullified ? 0 : thresholdReducedDamage;

  const damageCalculated = context.recorder.record({
    eventType: "DamageCalculated",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: context.skillUseId,
    ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: observation.damageWillBeAppliedEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: attacker.battleUnitId,
    targetUnitIds: [target.battleUnitId],
    payload: {
      skillDefinitionId: context.skillDefinitionId,
      effectActionDefinitionId: profile.effectActionDefinitionId,
      hitIndex: profile.hitIndex,
      targetUnitId: target.battleUnitId,
      attackerAttack: attacker.combatStats.attack,
      defenderDefense: target.combatStats.defense,
      effectiveDefense: rawDamageResult.effectiveDefense,
      defenseIgnoreRate: profile.piercing.defenseIgnoreRate,
      shieldIgnoreRate: profile.piercing.shieldIgnoreRate,
      damageReductionIgnoreRate: profile.piercing.damageReductionIgnoreRate,
      baseDamage: rawDamageResult.baseDamage,
      skillPower: rawDamageResult.skillPower,
      skillPowerFormulaKind: rawDamageResult.skillPowerFormulaKind,
      skillPowerMultiplier: rawDamageResult.skillPowerMultiplier,
      skillPowerBonus: rawDamageResult.skillPowerBonus,
      skillPowerAfterBonus: rawDamageResult.skillPowerAfterBonus,
      attributeMultiplier: rawDamageResult.attributeMultiplier,
      attackerAttribute: attacker.attribute,
      defenderAttribute: target.attribute,
      isFavorableAttribute: rawDamageResult.isFavorableAttribute,
      isSubAttributeFavorable: rawDamageResult.isSubAttributeFavorable,
      attackerAffinityBonus: attacker.combatStats.affinityBonus,
      ...subAttributePayload(attacker),
      criticalMultiplier: observation.critical.multiplier,
      outgoingDamageMultiplier: rawDamageResult.outgoingDamageMultiplier,
      incomingDamageMultiplier: rawDamageResult.incomingDamageMultiplier,
      actionDamageMultiplier: rawDamageResult.actionDamageMultiplier,
      confusionDamageMultiplier: rawDamageResult.confusionDamageMultiplier,
      rawPreTruncationDamage: rawDamageResult.preTruncationDamage,
      preTruncationDamage,
      // 凍結解除増幅（R-STS-03）は適用しないため、この経路では常に中立値になる。
      freezeMultiplier: 1,
      guardRate: intervention.guardRate,
      guardMultiplier: damageModifierMultipliers.guardMultiplier,
      guardMultiplierDecimal: damageModifierMultipliers.guardMultiplierDecimal,
      thresholdReductionMultiplier: thresholdReduction.multiplier,
      damageImmunityNullified: damageImmunity.nullified,
      finalDamage,
      damageType: profile.damageType,
    },
  });

  // R-LNK-01／R-LNK-02: リンク分は軽減後・シールド吸収前の量から差し引いて分配する。
  const linkDistribution = allocateDamageLinks(finalDamage, intervention.damageLinks);
  const application = yield* applyConfirmedDamageSteps(
    context,
    working,
    attacker.battleUnitId,
    target.battleUnitId,
    profile,
    linkDistribution.retainedDamage,
    damageCalculated.eventId,
  );
  let lastEventId = application.lastEventId;
  if (application.kind !== "APPLIED") {
    return { kind: application.kind, lastEventId };
  }

  // R-DMG-07: 軽減を実際に適用したインスタンスだけを`INCOMING_HIT`消費する。`DamageApplied`の
  // 後に行うのは、失効起点の連鎖が付与するシールド・サブユニットを、計算済みのこのヒット
  // 自身の吸収先にしないためである。
  for (const applied of thresholdReduction.appliedEffects) {
    lastEventId = yield* consumeAndExpire(
      context,
      working,
      target.battleUnitId,
      "INCOMING_HIT",
      lastEventId,
      applied.effectInstanceId,
    );
  }
  // R-EFF-07: 条件付き補正（`onlyWhenConditionMet`）は、このヒットで条件が成立した
  // インスタンスだけを消費する（通常ヒットと同じ）。
  lastEventId = yield* consumeConditionMetDamageModifiers(
    context,
    working,
    attacker.battleUnitId,
    target.battleUnitId,
    damageModifierMultipliers,
    lastEventId,
  );

  // R-INT-01 #3／R-LNK-01〜03: 確定後にリンクを発生させる。
  const linked = yield* applyLinkedDamageSteps(
    context,
    working,
    target.battleUnitId,
    profile.damageType,
    finalDamage,
    linkDistribution.allocations,
    application.damageAppliedEventId ?? lastEventId,
    lastEventId,
  );
  lastEventId = linked.lastEventId;
  if (linked.kind === "INTERRUPT") {
    return { kind: "INTERRUPT", lastEventId };
  }

  // R-INT-01 #4／R-INT-03: 確定後に反射を発生させる。
  const reflected = yield* applyReflectedDamageSteps(
    context,
    working,
    attacker.battleUnitId,
    target.battleUnitId,
    profile.damageType,
    finalDamage,
    intervention.reflects,
    application.damageAppliedEventId ?? lastEventId,
    lastEventId,
  );
  lastEventId = reflected.lastEventId;
  if (reflected.kind === "INTERRUPT") {
    return { kind: "INTERRUPT", lastEventId };
  }

  // R-FUP-01 #9／R-SUB-02第3項: 付与はダメージの適用が完了した後に定義順で行う（付与した
  // 行動速度低下などが、このヒット自身の計算に影響しない）。各付与の直前に使用者・対象の
  // 生存を再検証する — 付与はEffectAction解決の対象判定（R-ACTN-01 #2）を経由しないため、
  // ここで止めないと、このヒットや先の付与が起こした連鎖で倒れた対象へ効果が残る。
  for (const grant of spec.onHitGrants ?? []) {
    const beforeGrant = revalidateHit(context, working, attacker.battleUnitId, target.battleUnitId);
    if (beforeGrant.kind !== "CONTINUE") {
      return { kind: beforeGrant.kind, lastEventId };
    }
    const granted = yield* driveRemovalSteps(
      context,
      working,
      grant(target.battleUnitId, attacker.battleUnitId, Array.from(working.values()), lastEventId),
    );
    lastEventId = granted.lastEventId;
  }
  return { kind: "APPLIED", lastEventId };
}
