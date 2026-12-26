import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  applyOneAdditionalAttackHitSteps,
  grantedDamageFormula,
  type AdditionalAttackHitSpec,
  type AdditionalAttackOnHitGrant,
} from "./additional-attack-hit.js";
import type { DamageEventContext, DamageStep, HitInterception } from "./damage-event-context.js";
import { driveRemovalSteps } from "./damage-hit-chain.js";
import { settleAttackDeathSurvivalsSteps } from "./damage-hit-point-application.js";
import type { AttackId, DomainEventId } from "../../shared/event-ids.js";
import type { DamageType } from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { RandomSource } from "../../ports/random-source.js";
import type { BattleUnitId } from "../../shared/ids.js";

/**
 * R-FUP-01（Issue #474）: 1回のスキル使用に相乗りする追撃1件分の解決素材。
 * 元の`AppliedEffect`は追撃の前に失効しているため、呼び出し側が捕捉時に写した値と
 * Catalogから引き直した定義内容を平データとして渡す。
 */
export interface FollowUpAttackRider {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  /** ライダーを付与したユニット（onHitEffectの帰属先）。Memory由来等では`undefined`。 */
  readonly sourceUnitId?: BattleUnitId;
  readonly damageType: DamageType;
  /** 付与時に確定した、付与者の攻撃力 × 威力（R-FUP-01 #7）。 */
  readonly magnitude: number;
  readonly onHitEffectActionDefinitionIds?: readonly EffectActionDefinitionId[];
  /** 相乗りした攻撃。追撃は独立した攻撃として採番せず、この攻撃のヒットとして記録する。 */
  readonly attackId?: AttackId;
  readonly interception?: HitInterception;
}

/** `applySubUnitAdditionalDamageSteps`と同じ形の結果（中断は独立フラグで表す）。 */
export interface FollowUpAttackResult {
  readonly lastEventId: DomainEventId;
  readonly interrupted: boolean;
}

/**
 * R-FUP-01: スキル使用のDAMAGE区間の終わりに1回だけ、捕捉済みの
 * ライダーごと×攻撃対象ごとに追撃ヒットを解決する。
 *
 * 1ヒット分の計算と解決は`applyOneAdditionalAttackHitSteps`（R-DMG-10）へ委譲する。
 * 会心は`criticalTargetUnitIds`（元の攻撃がスキル使用の中で会心を当てた対象）に従う。
 *
 * ライダーの並びと対象列は解決を始める前に確定済み（`FollowUpAttackCapture`）であり、
 * 追撃自身のPS/Memory連鎖が新しいライダーを付与しても同じ攻撃で連鎖的に追撃は増えない
 * （`applySubUnitAdditionalDamageSteps`と同じ規約）。
 */
export function* applyFollowUpAttacksSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  random: RandomSource,
  attackerUnitId: BattleUnitId,
  riders: readonly FollowUpAttackRider[],
  targetUnitIds: readonly BattleUnitId[],
  criticalTargetUnitIds: ReadonlySet<BattleUnitId>,
  parentEventId: DomainEventId,
  /** 1件の追撃を、致死耐えの精算と効果の失効まで終えるたびに呼ぶ。中断した追撃では呼ばない。 */
  onRiderResolved?: (riderIndex: number, lastEventId: DomainEventId) => void,
): Generator<DamageStep, FollowUpAttackResult, readonly BattleUnit[] | undefined> {
  let lastEventId = parentEventId;
  // 追撃ヒットのヒット番号は追撃列の中で0からの通し番号にする（R-SUB-02の追加ヒットと
  // 同じく、元のDAMAGE EffectActionのヒット番号とは別系列）。
  let followUpHitIndex = 0;
  for (const [riderIndex, rider] of riders.entries()) {
    const riderContext: DamageEventContext = {
      ...context,
      ...(rider.attackId !== undefined ? { attackId: rider.attackId } : {}),
      ...(rider.interception !== undefined ? { interception: rider.interception } : {}),
    };
    for (const targetUnitId of targetUnitIds) {
      const attacker = working.get(attackerUnitId);
      if (attacker === undefined || isDefeated(attacker)) {
        // R-SKL-01: 使用者の戦闘不能は残りの追撃を未解決のまま中断する。中断してもこの追撃で
        // 使った致死耐えは精算する（R-INT-01 #5）。
        lastEventId = yield* settleFollowUpDeathSurvivalsSteps(context, working, lastEventId);
        return { lastEventId, interrupted: true };
      }
      const target = working.get(targetUnitId);
      if (target === undefined || isDefeated(target)) {
        // R-ACTN-01 #2: 既に戦闘不能な対象は飛ばす。
        continue;
      }
      const hitIndex = followUpHitIndex;
      followUpHitIndex += 1;
      const followUpHit = yield* applyOneAdditionalAttackHitSteps(
        riderContext,
        working,
        random,
        attackerUnitId,
        targetUnitId,
        followUpAttackHitSpec(
          riderContext,
          rider,
          hitIndex,
          criticalTargetUnitIds.has(targetUnitId),
        ),
        lastEventId,
      );
      lastEventId = followUpHit.lastEventId;
      if (followUpHit.kind === "INTERRUPT") {
        lastEventId = yield* settleFollowUpDeathSurvivalsSteps(context, working, lastEventId);
        return { lastEventId, interrupted: true };
      }
    }
    // R-INT-01 #5: この追撃で使った致死耐えを1回分消費し、次の追撃は別の攻撃として耐える。
    lastEventId = yield* settleFollowUpDeathSurvivalsSteps(context, working, lastEventId);
    // R-EFF-07: ライダーごとの追撃は別の攻撃。この追撃で使い切った効果を次の追撃へ
    // 持ち越さず、次の追撃では改めて1回分を消費する。
    if (context.finalizeConsumedEffectDurations !== undefined) {
      const finalized = yield* driveRemovalSteps(
        context,
        working,
        context.finalizeConsumedEffectDurations(Array.from(working.values()), lastEventId),
      );
      lastEventId = finalized.lastEventId;
    }
    context.beginNextAttack?.();
    onRiderResolved?.(riderIndex, lastEventId);
  }
  return { lastEventId, interrupted: false };
}

/** R-INT-01 #5: 1件の追撃（1回の攻撃）で使った致死耐えを精算し、次の追撃のため台帳を空にする。 */
function* settleFollowUpDeathSurvivalsSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  parentEventId: DomainEventId,
): Generator<DamageStep, DomainEventId, readonly BattleUnit[] | undefined> {
  if (context.attackDeathSurvivals === undefined) {
    return parentEventId;
  }
  const lastEventId = yield* settleAttackDeathSurvivalsSteps(
    context,
    working,
    context.attackDeathSurvivals,
    parentEventId,
  );
  context.attackDeathSurvivals.clear();
  return lastEventId;
}

function followUpAttackHitSpec(
  context: DamageEventContext,
  rider: FollowUpAttackRider,
  hitIndex: number,
  critical: boolean,
): AdditionalAttackHitSpec {
  const grantOnHit = context.grantFollowUpOnHitEffect;
  return {
    effectActionDefinitionId: rider.effectActionDefinitionId,
    hitIndex,
    damageType: rider.damageType,
    // 元の攻撃が命中した場合だけ呼ばれる（乱数非消費）。
    accuracyMode: "GUARANTEED",
    critical,
    damageFormula: grantedDamageFormula(rider.magnitude),
    ...(grantOnHit !== undefined && rider.onHitEffectActionDefinitionIds !== undefined
      ? {
          onHitGrants: rider.onHitEffectActionDefinitionIds.map(
            (effectActionDefinitionId): AdditionalAttackOnHitGrant =>
              (targetUnitId, attackerUnitId, units, parentEventId) =>
                grantOnHit(
                  targetUnitId,
                  effectActionDefinitionId,
                  attackerUnitId,
                  rider.sourceUnitId,
                  units,
                  parentEventId,
                ),
          ),
        }
      : {}),
  };
}
