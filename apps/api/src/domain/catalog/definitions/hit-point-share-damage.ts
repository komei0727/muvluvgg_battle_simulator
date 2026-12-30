import type { DamagePayload } from "./effect-action-payload.js";
import { referencesHitPointRatio } from "./formula-definition.js";

/**
 * R-CRT-04の「HP×N%**分**のダメージを与える」型か。HPの一部をそのままダメージ量にする攻撃で、
 * 会心も有利属性の倍率（R-ATR-02）も乗らず、最終ダメージの上限（R-DMG-02）を持てる。
 *
 * 「消費分HP×N%」型とはFormulaの形で区別できないため、会心しないという宣言と併せて判定する。
 */
export function isHitPointShareDamage(
  payload: Pick<DamagePayload, "formula" | "critical">,
): boolean {
  return payload.critical.mode === "PREVENTED" && referencesHitPointRatio(payload.formula);
}
