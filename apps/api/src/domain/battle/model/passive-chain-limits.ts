/**
 * `11_インフラストラクチャ設計.md`「SimulationExecutionGuard」が保持する
 * 「PS候補スタック深度」「1解決スコープ内の効果解決数」の上限判定。ガード自身は
 * 勝敗を決定せず、上限超過を構造化された結果として通知するだけに留める
 * （`09_アプリケーション設計.md`「ガードの値を戦闘ルールの判定には使用しない」）。
 * 計数と照合は`ResolutionExecutionGuard`が行う。
 */
export interface PassiveChainLimits {
  readonly maxPassiveDepth: number;
  readonly maxEffectsPerScope: number;
  /**
   * `RuntimeCounterChanged`の候補解決へ再帰する深さの上限（R-EFF-11、全スコープ共通）。
   * `RuntimeCounterChanged`を自身の`counterUpdates.trigger`に持つ誤ったCatalog定義は、
   * 更新→発行→更新を候補の発動なしに繰り返すため、PS深度・効果解決数・総イベント数の
   * どの上限よりも先に呼び出しスタックを使い尽くし得る。
   */
  readonly maxEffectRuntimeCounterDepth: number;
}

export type PassiveChainLimitViolationReason =
  | "MAX_PASSIVE_DEPTH_EXCEEDED"
  | "MAX_EFFECTS_PER_SCOPE_EXCEEDED"
  | "MAX_EFFECT_RUNTIME_COUNTER_DEPTH_EXCEEDED";

export type PassiveChainLimitCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: PassiveChainLimitViolationReason };

export function checkPassiveDepth(
  depth: number,
  limits: PassiveChainLimits,
): PassiveChainLimitCheck {
  return depth > limits.maxPassiveDepth
    ? { ok: false, reason: "MAX_PASSIVE_DEPTH_EXCEEDED" }
    : { ok: true };
}

export function checkEffectsResolvedCount(
  count: number,
  limits: PassiveChainLimits,
): PassiveChainLimitCheck {
  return count > limits.maxEffectsPerScope
    ? { ok: false, reason: "MAX_EFFECTS_PER_SCOPE_EXCEEDED" }
    : { ok: true };
}

export function checkEffectRuntimeCounterDepth(
  depth: number,
  limits: PassiveChainLimits,
): PassiveChainLimitCheck {
  return depth > limits.maxEffectRuntimeCounterDepth
    ? { ok: false, reason: "MAX_EFFECT_RUNTIME_COUNTER_DEPTH_EXCEEDED" }
    : { ok: true };
}
