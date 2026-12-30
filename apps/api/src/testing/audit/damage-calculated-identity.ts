import {
  exactRatioIsOne,
  exactRatioOfDecimal,
  timesRatioExactly,
} from "../../domain/shared/decimal-sum.js";

/**
 * `08_ドメインイベント.md`「payload単体での再現可能性」の恒等式を、`DAMAGE_CALCULATED`
 * （`DamageCalculated`）の計算項目だけから評価する。記録済みの中間値を使わず、
 * 基礎ダメージから最終ダメージまでを導く。
 *
 * 省略された項目は乗算の中立値1（加算値・率は0）として読む。項目を足す前に録取したログ
 * でも成り立たせるためである。
 */
export interface ReproducedDamage {
  readonly rawPreTruncationDamage: number;
  readonly preTruncationDamage: number;
  readonly finalDamage: number;
}

export function reproduceDamageCalculated(
  details: Readonly<Record<string, unknown>>,
): ReproducedDamage {
  const num = (key: string, fallback: number): number => {
    const value = details[key];
    return typeof value === "number" ? value : fallback;
  };
  // R-DMG-08 #10: 計算に使う威力は、加算と0下限を適用した直後の記録値。
  // `skillPowerAfterBonus`を持たないログ（加算の導入前）は`skillPower`そのものを使う。
  const skillPower = num("skillPowerAfterBonus", num("skillPower", 1));
  const rawPreTruncationDamage =
    num("baseDamage", 1) *
    skillPower *
    num("skillPowerMultiplier", 1) *
    num("attributeMultiplier", 1) *
    num("criticalMultiplier", 1) *
    num("outgoingDamageMultiplier", 1) *
    num("incomingDamageMultiplier", 1) *
    num("actionDamageMultiplier", 1) *
    num("confusionDamageMultiplier", 1);
  // R-DMG-09: ガード倍率は記録された正確な10進表記（`guardMultiplierDecimal`。無い場合は
  // `guardMultiplier`の最短表記）を10進のまま掛けて切り捨てる（エンジンの`guardedDamage`と
  // 同じ）。ガードが無ければbinary64のまま。
  const covered = rawPreTruncationDamage * num("freezeMultiplier", 1) * (1 - num("guardRate", 0));
  const decimalText = details["guardMultiplierDecimal"];
  const guardRatio = exactRatioOfDecimal(
    typeof decimalText === "string" ? decimalText : num("guardMultiplier", 1),
  );
  const guarded = exactRatioIsOne(guardRatio)
    ? { value: covered, floored: Math.floor(covered) }
    : timesRatioExactly(covered, guardRatio);
  const preTruncationDamage = guarded.value;
  const truncated = Math.max(1, guarded.floored);
  // R-DMG-02 #5: 上限を宣言した攻撃だけが`damageCap`を持つ。
  const finalDamage =
    details["damageImmunityNullified"] === true
      ? 0
      : Math.min(
          Math.max(1, Math.floor(truncated * num("thresholdReductionMultiplier", 1))),
          num("damageCap", Infinity),
        );
  return { rawPreTruncationDamage, preTruncationDamage, finalDamage };
}
