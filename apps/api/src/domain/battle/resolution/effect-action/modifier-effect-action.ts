import { grantEffect } from "../../effects/effect-grant-service.js";
import { recalculateCombatStatsSteps } from "../../effects/combat-stat-recalculation-service.js";
import {
  completeGrant,
  driveRemovalSteps,
  evaluateGrantMagnitude,
  rejectIfImmune,
  type EffectActionHandler,
  type NonMarkerRemovalOutcome,
  type SteppedEffectActionHandler,
} from "./effect-action-handler.js";
import { eventContextOf, grantSourceOf, requireActorUnit } from "./effect-action-group-context.js";

/**
 * 付与時点でFormulaを一度だけ評価し、その結果を`AppliedEffect.magnitude`として
 * 保持する補正系の継続効果（R-ACTN-03）。実際の適用はそれぞれの消費側が行うため、
 * CombatStatsを変更せず`combat-stat-recalculation-service.ts`も呼ばない
 * （`APPLY_STAT_MOD`/`MODIFY_RESOURCE_CAPACITY`との違い）。
 *
 * - `APPLY_HEALING_MOD`（R-HEAL-02）: 符号付き割合の回復量補正。実際の適用は
 *   `heal-application-service.ts`が`composeHealingRate`で合成する。
 * - `APPLY_CONTINUOUS_HEAL`（R-HEAL-03）: 付与時点では回復せず、`timing.eventType`が
 *   発生した時点で`continuous-heal-service.ts`がR-HEAL-01と同じ手順で回復する。
 *   回復量Formulaは既定では発火のたびに評価し直す（`MAX_HP_RATIO`/`MISSING_HP_RATIO`が
 *   発火時点の対象HPを参照するため）ので、ここで評価した`magnitude`は監査用の付与時
 *   snapshotに留まる。`evaluation: ON_APPLY`の場合だけ、この`magnitude`が毎回の回復量になる。
 */
export const resolveContinuousModifier: EffectActionHandler<
  "APPLY_HEALING_MOD" | "APPLY_CONTINUOUS_HEAL"
> = (input): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  const magnitude = evaluateGrantMagnitude(input, effectAction.payload.formula);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};

/**
 * R-DMG-04: 与/被ダメージ補正を付与する。向き・対象ダメージタイプ・動的条件・閾値は
 * `AppliedEffect.damageModifier`へ焼き込み、集計は`combat/damage-modifier-policy.ts`が
 * ヒットごとに行う。重複なし（`NON_STACKABLE`）は`duplicate: false`で付与し、合成で同種の
 * 最強1件だけを採用させる。採用対象が入れ替わった既存インスタンスの`EffectiveEffectChanged`は
 * `APPLY_STAT_MOD`と同じ再計算（`recalculateCombatStatsSteps`）が発行する。
 */
export const resolveApplyDamageMod: SteppedEffectActionHandler<"APPLY_DAMAGE_MOD"> = function* (
  input,
) {
  const { context, box, application, effectAction, startingEventId } = input;
  const magnitude = evaluateGrantMagnitude(input, effectAction.payload.formula);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  const beforeGrantUnits = box.units;
  const grantResult = grantEffect(
    eventContextOf(context),
    box.units,
    {
      definition: effectAction,
      ...grantSourceOf(context),
      targetUnitId: application.targetUnitId,
      duplicate: effectAction.payload.stacking.mode === "STACKABLE",
      magnitude,
      damageModifier: {
        direction: effectAction.payload.direction,
        damageType: effectAction.payload.damageType,
        ...(effectAction.payload.condition !== undefined
          ? { condition: effectAction.payload.condition }
          : {}),
        ...(effectAction.payload.damageThreshold !== undefined
          ? { damageThreshold: effectAction.payload.damageThreshold }
          : {}),
        ...(effectAction.payload.guard === true ? { guard: true as const } : {}),
      },
      durationDefinition: effectAction.payload.duration,
    },
    startingEventId,
  );
  // 重複あり（`STACKABLE`）は採用状態が変わらないため、従来どおり再計算を通さない。
  if (effectAction.payload.stacking.mode === "STACKABLE") {
    return completeGrant(input, grantResult);
  }
  box.units = grantResult.units;
  return completeGrant(
    input,
    yield* driveRemovalSteps(
      input,
      recalculateCombatStatsSteps(
        eventContextOf(context),
        beforeGrantUnits,
        box.units,
        application.targetUnitId,
        context.definitions.effectActions,
        grantResult.lastEventId,
        "EFFECT_APPLIED",
        grantResult.grant,
      ),
    ),
  );
};

/**
 * R-DMG-08: `rateDelta`を付与時点に一度だけ評価し、符号付き割合として`magnitude`へ
 * 保持する。実際の適用はダメージ計算時に`combat/skill-power-modifier-policy.ts`が
 * 保持者の`isSkillPowerModifier`効果を乗算で合成して行うため、CombatStatsの再計算は不要。
 */
/**
 * R-SHD-04: `formula`を付与時点に一度だけ評価し、符号付き割合として`magnitude`へ保持する。
 * 実際の適用はシールド吸収時に`combat/shield-policy.ts`の`composeShieldDamageMultiplier`が
 * 保持者の`isShieldDamageModifier`効果をR-EFF-05の採用規則で合算して行う。重複なし
 * （`NON_STACKABLE`）は`duplicate: false`で付与し、同種の最強1件だけを採用させる。
 * 付与で採用対象が入れ替わった既存インスタンスの`EffectiveEffectChanged`は、
 * `APPLY_STAT_MOD`と同じ再計算（`recalculateCombatStatsSteps`）が発行する。
 */
export const resolveApplyShieldDamageMod: SteppedEffectActionHandler<"APPLY_SHIELD_DAMAGE_MOD"> =
  function* (input) {
    const { context, box, application, effectAction, startingEventId } = input;
    const magnitude = evaluateGrantMagnitude(input, effectAction.payload.formula);
    const rejected = rejectIfImmune(input, magnitude);
    if (rejected !== undefined) {
      return rejected;
    }
    const beforeGrantUnits = box.units;
    const grantResult = grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: effectAction.payload.stacking.mode === "STACKABLE",
        magnitude,
        isShieldDamageModifier: true,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    );
    box.units = grantResult.units;
    return completeGrant(
      input,
      yield* driveRemovalSteps(
        input,
        recalculateCombatStatsSteps(
          eventContextOf(context),
          beforeGrantUnits,
          box.units,
          application.targetUnitId,
          context.definitions.effectActions,
          grantResult.lastEventId,
          "EFFECT_APPLIED",
          grantResult.grant,
        ),
      ),
    );
  };

export const resolveApplySkillPowerMod: EffectActionHandler<"APPLY_SKILL_POWER_MOD"> = (
  input,
): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  const magnitude = evaluateGrantMagnitude(input, effectAction.payload.rateDelta);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude,
        isSkillPowerModifier: true,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};

/**
 * R-DMG-08: `powerDelta`を付与時点に一度だけ評価し、Catalogの`power`と同じ尺度の加算値として
 * `magnitude`へ保持する。適用はダメージ計算時に`combat/skill-power-modifier-policy.ts`が
 * 保持者の`isSkillPowerBonus`効果を合計して行う。
 */
export const resolveApplySkillPowerBonus: EffectActionHandler<"APPLY_SKILL_POWER_BONUS"> = (
  input,
): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  const magnitude = evaluateGrantMagnitude(input, effectAction.payload.powerDelta);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude,
        isSkillPowerBonus: true,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};

/**
 * ON_ATTACK_BONUS_DAMAGE_BUFF（M7-004、production例:
 * SKL_ELENA_MOODMAKER_EXの「攻撃時に攻撃力×15%のダメージを追加するバフ」）:
 * `APPLY_STAT_MOD`と同じ評価規約で`formula`を付与時点に一度だけ評価し、結果を
 * `magnitude`（`AppliedEffect.isAttackDamageBonus: true`）として保持する。
 * 動的な毎ヒット再評価ではなく付与時snapshot — `damage-application-service.ts`は
 * Catalogを引けないため、判定に必要な値はすべて付与時点で`AppliedEffect`自身へ
 * 焼き込む（`resolveDamageImmunity`/`resolveDarkness`と同じ理由）。
 */
export const resolveApplyAttackDamageBonus: EffectActionHandler<"APPLY_ATTACK_DAMAGE_BONUS"> = (
  input,
): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  const magnitude = evaluateGrantMagnitude(input, effectAction.payload.formula);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude,
        isAttackDamageBonus: true,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};

/**
 * R-FUP-01（Issue #474、production例: `SKL_SUIRAN_CHAOS_PS3`「当該攻撃に威力35.88の
 * ENダメージ…を追加」）: 保持者の次のAS/EXスキル使用の攻撃に相乗りする追撃バフを
 * 付与する。`APPLY_ATTACK_DAMAGE_BONUS`と違い`magnitude`に意味を持たせない（0固定）—
 * 追撃のダメージは付与時snapshotではなく、追撃解決時に保持者（攻撃者）のステータスで
 * `payload.damage.formula`を評価するためである。ダメージ定義・onHitEffect参照は
 * `AppliedEffect`へ焼き込まず、解決側（`follow-up-attack-service.ts`）が
 * `effectActionDefinitionId`からCatalogを引き直す。
 */
export const resolveApplyFollowUpAttack: EffectActionHandler<"APPLY_FOLLOW_UP_ATTACK"> = (
  input,
): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  // R-FUP-01 #7・R-DMG-10: 追撃の基本ダメージは付与者の付与時の攻撃力で確定する。以後に付与者の
  // 攻撃力が変わっても戦闘不能になっても動かないよう、付与時に評価して焼き込む。
  const { formula } = effectAction.payload.damage;
  const magnitude =
    formula.kind === "SKILL_POWER"
      ? requireActorUnit(context, box).combatStats.attack * formula.power
      : evaluateGrantMagnitude(input, formula);
  const rejected = rejectIfImmune(input, magnitude);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude,
        isFollowUpAttack: true,
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};

/**
 * R-DMG-03（`TEMP_PIERCING_GRANT`、DMG-003）: 保持者が行う後続の
 * 攻撃へ一時的に防御貫通を上乗せする継続効果（R-ACTN-03）。3つの率は静的な
 * Catalog値のため`formula`を持たず、`magnitude`は使わない（0のまま）——
 * 1インスタンスが独立した3つの率を同時に持ちうるため、単一のスカラーへ
 * 畳み込めないためである。実際の合成は`combat/piercing-policy.ts`が
 * ヒットごとに行う（`APPLY_DAMAGE_MOD`と同じ責務分割）。
 */
export const resolveApplyPiercingMod: EffectActionHandler<"APPLY_PIERCING_MOD"> = (
  input,
): NonMarkerRemovalOutcome => {
  const { context, box, application, effectAction, startingEventId } = input;
  const rejected = rejectIfImmune(input, 0);
  if (rejected !== undefined) {
    return rejected;
  }
  return completeGrant(
    input,
    grantEffect(
      eventContextOf(context),
      box.units,
      {
        definition: effectAction,
        ...grantSourceOf(context),
        targetUnitId: application.targetUnitId,
        duplicate: true,
        magnitude: 0,
        piercing: {
          defenseIgnoreRate: effectAction.payload.defenseIgnoreRate,
          shieldIgnoreRate: effectAction.payload.shieldIgnoreRate,
          damageReductionIgnoreRate: effectAction.payload.damageReductionIgnoreRate,
        },
        durationDefinition: effectAction.payload.duration,
      },
      startingEventId,
    ),
  );
};
