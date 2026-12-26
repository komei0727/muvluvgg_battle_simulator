import type { DamageExecutionRecord } from "./damage-execution-record.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  subUnitAdditionalDamageSources,
  type SubUnitAdditionalDamageSource,
} from "./sub-unit-policy.js";
import type { AttackDeathSurvivalLedger } from "./defensive-intervention-policy.js";
import {
  applyOneAdditionalAttackHitSteps,
  type AdditionalAttackHitSpec,
} from "./additional-attack-hit.js";
import {
  emptySubUnitAdditionLedger,
  type DamageEventContext,
  type DamageHitOutcome,
  type DamageStep,
  type PendingSubUnitAddition,
  type SubUnitAdditionLedger,
} from "./damage-event-context.js";
import { settleReadyAttacksBeforeHit } from "./damage-hit-chain.js";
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
      const additionalHit = yield* applyOneAdditionalAttackHitSteps(
        context,
        working,
        random,
        owner.battleUnitId,
        target.battleUnitId,
        subUnitHitSpec(context, source, entry, hitIndex),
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
 * raw原文（`戦闘システム.md`）の「サブユニットが攻撃に対して追加するダメージは１ヒットとして
 * 扱われます」に従い、Nヒット回避（R-HIT-04）・被ヒット消費条件（R-EFF-07の`OUTGOING_HIT`／
 * `INCOMING_HIT`）・`HitConfirmed`／`CriticalCheckResolved`起点のPSも、追加ヒットを他の
 * ヒットと同じように観測する。
 */
function subUnitHitSpec(
  context: DamageEventContext,
  source: SubUnitAdditionalDamageSource,
  entry: PendingSubUnitAddition,
  hitIndex: number,
): AdditionalAttackHitSpec {
  const { formula, damageType, debuff } = source.additionalDamage;
  const grantDebuff = context.grantSubUnitAdditionalDamageDebuff;
  return {
    effectActionDefinitionId: source.effectActionDefinitionId,
    hitIndex,
    // R-SUB-02（`ApplySubunitPayload.additionalDamage.damageType`）: 明示がなければ契機に
    // なった攻撃のダメージタイプを引き継ぐ。
    damageType: damageType ?? entry.damageType,
    // 追加ヒットは所持者の「その攻撃」に加わるものであり、独立した命中特性を持たない。
    accuracyMode: entry.accuracyMode,
    critical: entry.critical,
    damageFormula: () => formula,
    subUnitProviderAttack: source.providerAttack,
    ...(debuff !== undefined && grantDebuff !== undefined
      ? {
          onHitGrants: [
            (targetUnitId, ownerUnitId, units, parentEventId) =>
              grantDebuff(
                targetUnitId,
                debuff.effectActionDefinitionId,
                ownerUnitId,
                units,
                parentEventId,
              ),
          ],
        }
      : {}),
  };
}
