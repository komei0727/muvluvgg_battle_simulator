import { grantEffect } from "../../effects/effect-grant-service.js";
import { grantPoisonContinuousDamage } from "../continuous-damage-service.js";
import { CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY } from "../../model/applied-effect.js";
import { isDefeated } from "../../model/battle-unit.js";
import {
  completeGrant,
  evaluateGrantMagnitude,
  rejectIfImmuneSteps,
  type SteppedEffectActionHandler,
} from "./effect-action-handler.js";
import {
  eventContextOf,
  findActorUnit,
  grantSourceOf,
  type EffectActionGroupContext,
  type UnitsBox,
} from "./effect-action-group-context.js";

/**
 * R-DOT-01〜04（DMG-008）: 付与時点ではダメージを与えず、保持者の`ActionStarted`で
 * `continuous-damage-service.ts`が発生させる継続効果として付与する
 * （`APPLY_CONTINUOUS_HEAL`と同じ構造）。
 *
 * R-DOT-01「付与時に付与者の攻撃力をスナップショットとして記録する」: 付与者の攻撃力を
 * `AppliedEffect.snapshot.sourceAttack`へ焼き込み、以後の攻撃力変化・付与者の戦闘不能に
 * 影響されないようにする。`formula`も`APPLY_STAT_MOD`と同じ評価規約で付与時に一度だけ
 * 評価して`magnitude`へ置く — `FIXED`/`BURN`はこれがそのまま固定ダメージ量になり、
 * `POISON`は発火時点の現在HPを参照し直す必要があるため監査用の付与時snapshotに留まる。
 */
/**
 * R-DOT-01: 付与時の攻撃力。Memoryには付与者のユニットがいないため、Memoryを指定した陣営の
 * 生存している味方の平均を使う（R-MEM-04）。
 */
function sourceAttackOf(context: EffectActionGroupContext, box: UnitsBox): number {
  const actor = findActorUnit(context, box);
  if (actor !== undefined) {
    return actor.combatStats.attack;
  }
  const attacks = box.units
    .filter((unit) => unit.side === context.sourceSide && !isDefeated(unit))
    .map((unit) => unit.combatStats.attack);
  return attacks.length === 0
    ? 0
    : attacks.reduce((total, attack) => total + attack, 0) / attacks.length;
}

export const resolveApplyContinuousDamage: SteppedEffectActionHandler<"APPLY_CONTINUOUS_DAMAGE"> =
  function* (input) {
    const { context, box, application, effectAction, startingEventId } = input;
    const magnitude = evaluateGrantMagnitude(input, effectAction.payload.formula);

    const rejected = yield* rejectIfImmuneSteps(input, magnitude);
    if (rejected !== undefined) {
      return rejected;
    }

    const grantContext = eventContextOf(context);
    const grantRequest = {
      definition: effectAction,
      ...grantSourceOf(context),
      targetUnitId: application.targetUnitId,
      duplicate: true,
      magnitude,
      continuousDamage: {
        continuousDamageKind: effectAction.payload.continuousDamageKind,
        damageType: effectAction.payload.damageType,
      },
      durationDefinition: effectAction.payload.duration,
      snapshot: { [CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY]: sourceAttackOf(context, box) },
    };
    // R-DOT-04「既存の毒へ再付与した場合、…一つの毒を残す」: 毒だけは新規インスタンスを
    // 追加せず既存へ統合する（R-STS-02の気絶と同じ、Q-EFF-10の既定に対する固有規則の上書き）。
    const grantResult =
      effectAction.payload.continuousDamageKind === "POISON"
        ? grantPoisonContinuousDamage(
            grantContext,
            box.units,
            grantRequest,
            context.definitions.effectActions,
            startingEventId,
          )
        : grantEffect(grantContext, box.units, grantRequest, startingEventId);
    // R-DOT-04: 期間も効果量も既存側が勝った再付与は何も変えないため`SKIPPED`。
    return completeGrant(input, grantResult, grantResult.resultKind);
  };
