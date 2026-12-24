import type { DamageExecutionRecord } from "./damage-execution-record.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  subUnitAdditionalDamageSources,
  type SubUnitAdditionalDamageSource,
} from "./sub-unit-policy.js";
import { guardedDamage, type AttackDeathSurvivalLedger } from "./defensive-intervention-policy.js";
import { isFavorableAttribute } from "./attribute-affinity-policy.js";
import { resolveDamageImmunity } from "./damage-immunity-policy.js";
import { composeDamageModifiers } from "./damage-modifier-policy.js";
import { resolveThresholdDamageReduction } from "./threshold-damage-reduction-policy.js";
import { evaluateFormula } from "../skill/formula-evaluator.js";
import {
  emptySubUnitAdditionLedger,
  type DamageEventContext,
  type DamageHitOutcome,
  type DamageStep,
  type PendingSubUnitAddition,
  type SubUnitAdditionLedger,
} from "./damage-event-context.js";
import {
  consumeAndExpire,
  consumeConditionMetDamageModifiers,
  driveRemovalSteps,
  settleReadyAttacksBeforeHit,
  findUnit,
  revalidateHit,
  unitForCalculation,
} from "./damage-hit-chain.js";
import { observeHitSteps, type HitObservationProfile } from "./damage-hit-observation.js";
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
import type { DomainEventId, EffectInstanceId } from "../../shared/event-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { RandomSource } from "../../ports/random-source.js";
import type { BattleUnitId } from "../../shared/ids.js";

/**
 * `applySubUnitAdditionalDamageSteps`の結果。`interrupted`は使用者の戦闘不能で追加
 * ヒットを未解決のまま残したことを表し、`ApplyDamageActionResult.interrupted`へ伝わる
 * （追加ヒットは`hits`に含まれないため`interruptedCount`では表せない）。
 */
export interface SubUnitAdditionalDamageResult {
  readonly lastEventId: DomainEventId;
  readonly interrupted: boolean;
}

/**
 * R-SUB-02（DMG-005）: 1つのDAMAGE EffectActionの解決が終わった直後に、使用者が保持する
 * サブユニットの追加ダメージをスキル使用の台帳（`context.subUnitAdditions`）へ記録する。
 * 台帳が無い（単体のDAMAGE解決）場合はこのDAMAGEの対象の分をその場で解決する。
 *
 * - 「所持者の攻撃対象ごとに追加ダメージを1ヒット加える」「複数対象への攻撃では、
 *   各対象へ1ヒットずつ加える」: この攻撃のヒットの**対象**を重複なく（初出順で）並べる。
 *   同じ対象への複数ヒットは1回にまとまる
 * - 数える単位はDAMAGE EffectAction 1回であり、同じ対象が同じスキル使用の複数DAMAGEに
 *   現れれば、そのDAMAGEの数だけ各体が加える（`SKL_SAYA_BUNNY_AS1`の2つのDAMAGEには
 *   2回加わる）。会心は抽選せず、そのDAMAGEでその対象へのヒットが1つでも会心なら会心に
 *   する（攻撃全体ではなく対象ごと、Issue #704）。追加ヒットはDAMAGE区間の終わり
 *   （`releasePendingSubUnitAdditionsSteps`）まで解決を持ち越す（後続stepの吸収より前、
 *   消費済み効果を残したまま解決するため）
 * - 所持者が同じサブユニットを複数保持していればその数だけ加える
 *   （production例: `SKL_OLGA_VETERAN_PS1`「サブユニット『カムラッドⅡ』を3つ付与する」）
 * - 使用者が途中で戦闘不能になり残りのヒットを中断した場合（R-SKL-01/R-SKL-03）は
 *   追加ダメージも行わない。既に戦闘不能になった対象も飛ばす（R-ACTN-01 #2）
 *
 * 各対象へ加えるサブユニットの並びは、その対象を狙ったDAMAGEのヒットが終わった時点の
 * 保持分で確定させる（`shieldDecayPools`と同じ規約）— 追加ダメージ自身のPS/Memory連鎖が
 * 新しいサブユニットを付与しても、同じ攻撃で連鎖的に追加ダメージが増えないようにする
 * ためである。実際の値（所持者の攻撃力・対象の防御力）だけを解決のつど最新状態から求める。
 */
export function* applySubUnitAdditionalDamageSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  random: RandomSource,
  attackerUnitId: BattleUnitId,
  outcomes: readonly DamageHitOutcome[],
  damageAction: Extract<EffectActionDefinition, { kind: "DAMAGE" }>,
  interrupted: boolean,
  parentEventId: DomainEventId,
): Generator<DamageStep, SubUnitAdditionalDamageResult, readonly BattleUnit[] | undefined> {
  const lastEventId = parentEventId;
  if (interrupted) {
    // 元のヒット列が既に中断されている（`interruptedCount`が表す）。
    return { lastEventId, interrupted: false };
  }
  const attacker = working.get(attackerUnitId);
  const sources = attacker === undefined ? [] : subUnitAdditionalDamageSources(attacker);
  const ledger = context.subUnitAdditions ?? emptySubUnitAdditionLedger();
  if (sources.length === 0 && ledger.pending.size === 0) {
    // サブユニットを保持していなければ未解決の追加ヒットも存在しない。
    return { lastEventId, interrupted: false };
  }
  if (attacker === undefined || isDefeated(attacker)) {
    // 最後のヒットの連鎖で使用者が戦闘不能になった場合、追加ヒットは未解決のまま残る
    // （R-SKL-01「未解決効果を中断する」）。
    return { lastEventId, interrupted: true };
  }
  // 「所持者の**攻撃対象**ごとに」（R-SUB-02第1項）が数えるのは、その攻撃が誰を
  // 狙ったかであって、攻撃自身のヒットが通ったかではない — 追加ダメージは独立した
  // 1ヒットとして自前の命中判定を持つ（`applyOneSubUnitAdditionalDamageSteps`）ため、
  // 元のヒットが回避されていても対象からは外さない。
  const targetUnitIds = [...new Set(outcomes.map((outcome) => outcome.targetUnitId))];
  if (sources.length > 0) {
    const { damageExecution } = context;
    const origin: DamageExecutionRecord = damageExecution ?? {
      attackStartHitPoints: context.attackStartHitPoints,
      deathSurvivals: context.attackDeathSurvivals ?? (new Map() as AttackDeathSurvivalLedger),
    };
    for (const targetUnitId of targetUnitIds) {
      const entries = ledger.pending.get(targetUnitId) ?? [];
      const critical = outcomes.some(
        (outcome) => outcome.targetUnitId === targetUnitId && outcome.isCritical,
      );
      // 範囲攻撃は対象ごとに適用されるため、肩代わりで同じユニットが同じDAMAGEの複数の
      // 元対象の分を受けると、ここへ複数回来る。同じDAMAGEの分は1回にまとめ、会心を合算する。
      const sameAttack =
        damageExecution === undefined
          ? undefined
          : entries.find((entry) => entry.origin === damageExecution);
      const intercepted = context.interception?.targetUnitIds.has(targetUnitId);
      if (sameAttack !== undefined) {
        sameAttack.critical ||= critical;
        if (intercepted === true) {
          sameAttack.intercepted = true;
        }
        continue;
      }
      entries.push({
        origin,
        damageType: damageAction.payload.damageType,
        accuracyMode: damageAction.payload.accuracy.mode,
        critical,
        ...(intercepted !== undefined ? { intercepted } : {}),
        ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
        sourceEffectInstanceIds: sources.map((source) => source.effectInstanceId),
      });
      ledger.pending.set(targetUnitId, entries);
    }
  }
  if (context.subUnitAdditions !== undefined) {
    // スキル使用の中ではDAMAGE区間の終わりまで持ち越す。
    return { lastEventId, interrupted: false };
  }
  return yield* releaseSubUnitAdditionsSteps(
    context,
    working,
    random,
    attackerUnitId,
    ledger,
    targetUnitIds.flatMap((targetUnitId) =>
      (ledger.pending.get(targetUnitId) ?? []).map((entry) => ({ targetUnitId, entry })),
    ),
    parentEventId,
  );
}

/** 台帳から取り出した追加ヒット1件と、その対象。 */
export interface SubUnitAdditionRelease {
  readonly targetUnitId: BattleUnitId;
  readonly entry: PendingSubUnitAddition;
}

function holdsSubUnit(owner: BattleUnit, sourceEffectInstanceId: EffectInstanceId): boolean {
  return owner.appliedEffects.some(
    (effect) =>
      effect.effectInstanceId === sourceEffectInstanceId &&
      effect.subUnit !== undefined &&
      effect.subUnit.durability > 0,
  );
}

/**
 * R-SUB-02: 保留中の追加ヒットがまだ起こり得るか。倒した対象、または発生元のサブユニットが
 * すべて失われた追加ヒットは起こらない。
 */
export function canSubUnitAdditionOccur(
  owner: BattleUnit,
  target: BattleUnit | undefined,
  entry: PendingSubUnitAddition,
): boolean {
  return (
    target !== undefined &&
    !isDefeated(target) &&
    entry.sourceEffectInstanceIds.some((id) => holdsSubUnit(owner, id))
  );
}

/**
 * R-SUB-02: 呼び出し側が台帳から取り出した追加ヒットを、渡された順に解決する。
 *
 * DAMAGEの直後（`applySubUnitAdditionalDamageSteps`）と、DAMAGE区間の終わりに残った
 * 対象をまとめて解決する経路（`resolution/`の`releasePendingSubUnitAdditionsSteps`）が共有する。
 */
export function* releaseSubUnitAdditionsSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  random: RandomSource,
  attackerUnitId: BattleUnitId,
  ledger: SubUnitAdditionLedger,
  releasing: readonly SubUnitAdditionRelease[],
  parentEventId: DomainEventId,
): Generator<DamageStep, SubUnitAdditionalDamageResult, readonly BattleUnit[] | undefined> {
  let lastEventId = parentEventId;
  for (const { targetUnitId, entry } of releasing) {
    for (const sourceEffectInstanceId of entry.sourceEffectInstanceIds) {
      lastEventId = yield* settleReadyAttacksBeforeHit(context, working, lastEventId);
      const owner = working.get(attackerUnitId);
      if (owner === undefined || isDefeated(owner)) {
        return { lastEventId, interrupted: true };
      }
      const target = working.get(targetUnitId);
      if (target === undefined || isDefeated(target)) {
        break;
      }
      // このサブユニットが直前の連鎖で解除・枯渇していれば追加ダメージも起きない。
      const source = subUnitAdditionalDamageSources(owner).find(
        (candidate) => candidate.effectInstanceId === sourceEffectInstanceId,
      );
      if (source === undefined || !holdsSubUnit(owner, sourceEffectInstanceId)) {
        continue;
      }
      // 追加ダメージのヒット番号は、このスキル使用の追加ダメージ列の中で0から通し番号に
      // する（元のDAMAGE EffectActionのヒット番号とは別系列であり、
      // `effectActionDefinitionId`もサブユニット側の定義IDになるため衝突しない）。
      const hitIndex = ledger.nextHitIndex;
      ledger.nextHitIndex += 1;
      const additionalHit = yield* applyOneSubUnitAdditionalDamageSteps(
        context,
        working,
        random,
        owner.battleUnitId,
        target.battleUnitId,
        source,
        {
          effectActionDefinitionId: source.effectActionDefinitionId,
          hitIndex,
          // R-SUB-02（`ApplySubunitPayload.additionalDamage.damageType`）: 明示が
          // なければこの追加ダメージの契機になった攻撃のダメージタイプを引き継ぐ。
          damageType: source.additionalDamage.damageType ?? entry.damageType,
          // 命中特性は契機になった攻撃から引き継ぐ（`damageType`の既定と同じ規約）。
          accuracyMode: entry.accuracyMode,
          criticalMode: entry.critical ? "GUARANTEED" : "PREVENTED",
          // R-SUB-02にもCatalogスキーマにも追加ダメージの貫通を表す項が無い。
          piercing: {
            defenseIgnoreRate: 0,
            shieldIgnoreRate: 0,
            damageReductionIgnoreRate: 0,
          },
          // R-SUB-02: 属性相性と与ダメージ補正は乗らない（実機確認）。
          excludesAttackerDamageBonuses: true,
        },
        lastEventId,
      );
      lastEventId = additionalHit.lastEventId;
      // 追加ヒット自身の観測・吸収連鎖で使用者が戦闘不能になった場合も、残る追加ヒットを
      // 解決せずここで打ち切る（R-SKL-01）。
      if (additionalHit.kind === "INTERRUPT") {
        return { lastEventId, interrupted: true };
      }
    }
  }
  return { lastEventId, interrupted: false };
}

/**
 * `applySubUnitAdditionalDamageSteps`が1体×1対象について行う解決。
 *
 * raw原文（`戦闘システム.md`）の「サブユニットが攻撃に対して追加するダメージは
 * １ヒットとして扱われます」に従い、通常ヒットとまったく同じ観測（`observeHitSteps`）と
 * 適用（`applyConfirmedDamageSteps`）を通す。これによりNヒット回避（R-HIT-04）・
 * 被ヒット消費条件（R-EFF-07の`OUTGOING_HIT`/`INCOMING_HIT`）・`HitConfirmed`／
 * `CriticalCheckResolved`起点のPSが、追加ヒットも他のヒットと同じように観測できる。
 *
 * 通常ヒットと異なるのは**ダメージ計算だけ**で、R-SUB-02が定める次の点に限られる。
 *
 * - 基礎値は`SUBUNIT_ADDITIONAL_DAMAGE` Formulaの結果そのもの（`damage-calculator.ts`の
 *   防御力減衰を経由しない、「追加ダメージでは通常の防御力減衰を行わない」）。属性相性と
 *   与ダメージ補正は掛けない（実機確認）。会心倍率・被ダメージ補正は通常ヒットと同じく掛ける
 * - 会心は抽選しない。呼び出し側が元になったDAMAGEのその対象への会心有無から`GUARANTEED`／
 *   `PREVENTED`を渡す（`CriticalCheckResolved`自体は他のヒットと同じく発行し、乱数は
 *   消費しない、Issue #704）
 * - 貫通（`piercing`）を持たない。R-SUB-02にもCatalogスキーマにも対応する項が無い
 *
 * `accuracy`は契機になった攻撃のものを引き継ぐ（`damageType`の既定と同じ規約）—
 * 追加ヒットは所持者の「その攻撃」に加わるものであり、独立した命中特性を持たない。
 */
function* applyOneSubUnitAdditionalDamageSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  random: RandomSource,
  attackerUnitId: BattleUnitId,
  targetUnitId: BattleUnitId,
  source: SubUnitAdditionalDamageSource,
  profile: HitObservationProfile,
  parentEventId: DomainEventId,
): Generator<DamageStep, ConfirmedDamageApplication, readonly BattleUnit[] | undefined> {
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
  // R-INT-01（DMG-006）: 追加ヒットも`DamageWillBeApplied`を発行する1ヒットである以上、
  // 防御介入の評価点を通常ヒットと分けない（`observeHitSteps`と
  // `applyConfirmedDamageSteps`を共有しているのと同じ理由）。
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
  // R-EFF-07: サブユニットの追加ダメージも元の攻撃の一部であり、同じ有効効果で計算する。
  const owner = unitForCalculation(
    context,
    findUnit(working, attackerUnitId, "attacker.battleUnitId"),
  );
  const target = unitForCalculation(
    context,
    findUnit(working, intervention.defenderUnitId, "hits[].targetUnitId"),
  );

  const formulaContext = {
    skillSource: owner,
    target,
    allUnits: Array.from(working.values()),
    subUnitProviderAttack: source.providerAttack,
  };
  const formulaResult = evaluateFormula(
    source.additionalDamage.formula,
    formulaContext,
    "subUnit.additionalDamage.formula",
  );
  // R-DMG-04（DMG-002）: 追加ダメージは1ヒットとして扱うため被ダメージ補正は乗るが、
  // 攻撃側の与ダメージ補正は乗らない（R-SUB-02、実機確認）。
  //
  // 集計はR-DMG-04末尾どおり`DamageWillBeApplied`の連鎖解決**後**にやり直す —
  // `observeHitSteps`が集計したsnapshotを使い回すと、公開イベントと`EVENT_PAYLOAD`条件が
  // 「実際には適用されない補正」を観測してしまう。
  const damageModifierMultipliers = composeDamageModifiers({
    attacker: owner,
    defender: target,
    damageType: profile.damageType,
    damageReductionIgnoreRate: profile.piercing.damageReductionIgnoreRate,
    // 攻撃開始時のHP割合で判定する条件は、元の攻撃と同じ開始時の値で判定する。
    attackStartHitPoints: context.attackStartHitPoints,
    skillUseId: context.skillUseId,
  });
  // Q-DMG-01「ダメージ計算の途中では丸めず、最終結果で小数部分を切り捨てる」＋
  // R-DMG-02 #1/#3「最低1ダメージ」。基礎値はFormulaの結果そのもので、`calculateDamage`の
  // 防御力減衰（基本ダメージ式）は経由しない。属性相性と与ダメージ補正は掛けない
  // （R-SUB-02、実機確認）。有利判定は記録のため残し、属性倍率だけを1にする。
  // 会心倍率は`observeHitSteps`が対象ごとに決めた会心（元になったDAMAGEのその対象への会心有無）
  // から得る（R-SUB-02、Issue #704）。
  // R-INT-02第2項（DMG-006）: 肩代わりの軽減率も通常ヒットと同じ位置
  // （最終切り捨ての前）で掛ける。
  const favorable = isFavorableAttribute(owner.attribute, target.attribute);
  const subFavorable =
    !favorable &&
    owner.subAttribute !== undefined &&
    isFavorableAttribute(owner.subAttribute, target.attribute);
  const rawPreTruncationDamage =
    formulaResult * observation.critical.multiplier * damageModifierMultipliers.incomingMultiplier;
  const guarded = guardedDamage(
    rawPreTruncationDamage,
    intervention.guardRate,
    damageModifierMultipliers.guardRatio,
  );
  const preTruncationDamage = guarded.preTruncationDamage;
  const truncatedDamage = Math.max(1, guarded.flooredDamage);
  // R-DMG-07: R-DMG-04と同じく追加ヒットにも閾値付き被ダメージ軽減が乗る（R-SUB-02が
  // 除外するのは防御力減衰だけ）。判定素材・再切り捨て・消費の扱いは通常ヒットと同じ。
  const thresholdReduction = resolveThresholdDamageReduction({
    attackStartHitPoints: context.attackStartHitPoints,
    attacker: owner,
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
  // R-DMG-02 #2「ダメージ無効が成立すれば結果を0とする」: 通常ヒットと同じく、
  // 切り捨て・R-DMG-07軽減後の値を「incoming raw damage」として対象の有効な
  // DAMAGE_IMMUNITYを判定する。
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
    sourceUnitId: owner.battleUnitId,
    targetUnitIds: [target.battleUnitId],
    payload: {
      skillDefinitionId: context.skillDefinitionId,
      effectActionDefinitionId: profile.effectActionDefinitionId,
      hitIndex: profile.hitIndex,
      targetUnitId: target.battleUnitId,
      attackerAttack: owner.combatStats.attack,
      defenderDefense: target.combatStats.defense,
      // R-SUB-02末尾「追加ダメージでは通常の防御力減衰を行わない」: Formulaが
      // 対象の防御力をそのまま差し引くため、減衰後の実効防御という概念を持たない。
      effectiveDefense: target.combatStats.defense,
      defenseIgnoreRate: profile.piercing.defenseIgnoreRate,
      shieldIgnoreRate: profile.piercing.shieldIgnoreRate,
      damageReductionIgnoreRate: profile.piercing.damageReductionIgnoreRate,
      // `DamageCalculated.skillPower`はFormula評価結果そのもの（補正適用前）。
      // DMG-012の`baseDamage`は持たない — R-SUB-02の基礎値は防御力減衰を経ないFormula値で
      // あり、基礎ダメージ（攻撃力−実効防御力）という概念を持たないためである。属性相性
      // 4欄は所持者の属性で判定した通常ヒットと同じ内容を持つ（Issue #704）。
      skillPower: formulaResult,
      skillPowerFormulaKind: source.additionalDamage.formula.kind,
      // R-DMG-08: サブユニット追加ダメージはスキル威力の項を持たないため常に1。
      skillPowerMultiplier: 1,
      skillPowerBonus: 0,
      // 加算の無い威力の項はFormula評価結果そのもの。
      skillPowerAfterBonus: formulaResult,
      attributeMultiplier: 1,
      attackerAttribute: owner.attribute,
      defenderAttribute: target.attribute,
      isFavorableAttribute: favorable,
      isSubAttributeFavorable: subFavorable,
      attackerAffinityBonus: owner.combatStats.affinityBonus,
      criticalMultiplier: observation.critical.multiplier,
      outgoingDamageMultiplier: 1,
      incomingDamageMultiplier: damageModifierMultipliers.incomingMultiplier,
      actionDamageMultiplier: 1,
      // R-CFS-02（DMG-009）: サブユニットの追加ダメージは混乱の対象外
      // （「ASの`DAMAGE` EffectActionだけに適用する」）ため常に1。
      confusionDamageMultiplier: 1,
      rawPreTruncationDamage,
      preTruncationDamage,
      // R-SUB-02: 凍結解除増幅（R-STS-03）は追加ヒットで行わない（「同じ攻撃の中で
      // 二重に数えない」）ため、この経路では常に中立値になる。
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
    owner.battleUnitId,
    target.battleUnitId,
    profile,
    linkDistribution.retainedDamage,
    damageCalculated.eventId,
  );
  let lastEventId = application.lastEventId;
  if (application.kind !== "APPLIED") {
    return { kind: application.kind, lastEventId };
  }

  // R-DMG-07: 通常ヒットと同じく、軽減を実際に適用したインスタンスだけをインスタンス
  // 指定で`INCOMING_HIT`消費する。消費（とそれを契機とするPS連鎖）は`DamageApplied`の
  // 後 — 失効起点の連鎖が付与するシールド・サブユニットが、計算済みのこの追加ヒット
  // 自身の吸収先になってはならない（R-EFF-07の一括消費と同じ順序）。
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
  // R-EFF-07: 追加ダメージも1ヒット（R-SUB-02）のため、条件付き補正（`onlyWhenConditionMet`）
  // のうちこのヒットで条件が成立したインスタンスを、通常ヒットと同じく消費する。
  // 与ダメージ補正は掛けていないため、攻撃側の分は消費しない。
  lastEventId = yield* consumeConditionMetDamageModifiers(
    context,
    working,
    owner.battleUnitId,
    target.battleUnitId,
    { ...damageModifierMultipliers, conditionMetOutgoingEffectInstanceIds: [] },
    lastEventId,
  );

  // R-INT-01 #3／R-LNK-01〜03: 追加ヒットも確定後にリンクを発生させる（通常ヒットと同じ）。
  // R-INT-01の評価順どおり反射（#4）より前である。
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

  // R-INT-01 #4／R-INT-03: 追加ヒットも確定後に反射を発生させる（通常ヒットと同じ）。
  const reflected = yield* applyReflectedDamageSteps(
    context,
    working,
    owner.battleUnitId,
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

  // R-SUB-02第3項「追加デバフが定義されている場合も対象ごとに適用する」。
  // 追加ダメージの適用が完了した後に付与する — デバフ（例:
  // `SKL_SHIRANA_SORA_AS1`の行動速度-20）が対象のCombatStatを変える前に、この
  // 追加ダメージ自身の計算を終えておくためである。
  //
  // 付与の直前に前提を再検証する。この追加ダメージ自身が対象を倒した場合や、
  // `DamageApplied`/`UnitDefeated`の連鎖が使用者を倒した場合、付与フックは通常の
  // EffectAction解決（`effect-action-group-resolver.ts`のR-ACTN-01 #2判定）を経由せず
  // 直接`grantEffect`まで進むため、ここで止めないと戦闘不能な対象へデバフが残り、
  // R-SKL-01の中断契約にも反する。
  const debuff = source.additionalDamage.debuff;
  if (debuff !== undefined && context.grantSubUnitAdditionalDamageDebuff !== undefined) {
    const beforeDebuff = revalidateHit(context, working, owner.battleUnitId, target.battleUnitId);
    if (beforeDebuff.kind !== "CONTINUE") {
      // 使用者の戦闘不能はこの攻撃の残りの追加ヒットも中断させる（R-SKL-01）。
      return { kind: beforeDebuff.kind, lastEventId };
    }
    const granted = yield* driveRemovalSteps(
      context,
      working,
      context.grantSubUnitAdditionalDamageDebuff(
        target.battleUnitId,
        debuff.effectActionDefinitionId,
        owner.battleUnitId,
        Array.from(working.values()),
        lastEventId,
      ),
    );
    lastEventId = granted.lastEventId;
  }
  return { kind: "APPLIED", lastEventId };
}
