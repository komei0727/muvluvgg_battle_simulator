import { ExecutionGuardExceededError } from "../../shared/errors.js";
import {
  checkEffectRuntimeCounterDepth,
  checkEffectsResolvedCount,
  checkPassiveDepth,
  type PassiveChainLimitCheck,
  type PassiveChainLimits,
  type PassiveChainLimitViolationReason,
} from "./passive-chain-limits.js";

/** 解決スコープの実行上限の超過。どの上限を超えたかを`reason`で区別できる。 */
export class ResolutionLimitExceededError extends ExecutionGuardExceededError {
  readonly reason: PassiveChainLimitViolationReason;

  constructor(reason: PassiveChainLimitViolationReason, detail?: string) {
    super(
      `PS chain resolution exceeded its execution guard: ${reason}${detail === undefined ? "" : ` (${detail})`}`,
    );
    this.reason = reason;
  }
}

/**
 * 1解決スコープの実行上限（決定B8）。通常行動・PS/メモリー連鎖・保留解除のすべての入口が
 * 同じインスタンスを共有する。入口ごとに作り直すと、各入口が上限未満でも合計が上限を超える
 * 連鎖を検出できない。
 *
 * - 効果解決数は累積し、減らさない。
 * - 深度は入れ子へ入る間だけ増やす。`counterUpdateDepth`と`removalDepth`は、連鎖の深さとは
 *   別の再帰（イベントが自分自身の契機を再生成する定義）を数えるため、互いに独立させる。
 *
 * PSの発動回数の制限（R-PS-07）は戦闘ルールであり、ここでは扱わない。
 */
export class ResolutionExecutionGuard {
  private readonly limits: PassiveChainLimits;
  private effectsResolved = 0;
  private opportunityDepth = 0;
  private counterUpdateDepth = 0;
  private removalDepth = 0;

  constructor(limits: PassiveChainLimits) {
    this.limits = limits;
  }

  /** 解決し終えた効果を1件数える。後続イベントの処理より先に呼ぶ — 後に回すと、効果が次の
   * PSを誘発し続ける連鎖で到達しない。 */
  countResolvedEffect(): void {
    this.effectsResolved += 1;
    assertWithinLimit(checkEffectsResolvedCount(this.effectsResolved, this.limits));
  }

  /** 発動機会1つの解決。同じ機会の候補数は深さに加算しない（決定B16）。 */
  withinOpportunity(run: () => void): void {
    this.opportunityDepth += 1;
    try {
      assertWithinLimit(checkPassiveDepth(this.opportunityDepth, this.limits));
      run();
    } finally {
      this.opportunityDepth -= 1;
    }
  }

  /** カウンター更新1件が発行した`RuntimeCounterChanged`の処理。 */
  withinCounterUpdate(run: () => void): void {
    this.counterUpdateDepth += 1;
    try {
      assertWithinLimit(
        checkEffectRuntimeCounterDepth(this.counterUpdateDepth, this.limits),
        `RuntimeCounterChanged self-triggering recursion exceeded ${this.limits.maxEffectRuntimeCounterDepth} rounds; a counterUpdates definition likely re-triggers itself from the RuntimeCounterChanged event it causes`,
      );
      run();
    } finally {
      this.counterUpdateDepth -= 1;
    }
  }

  /** イベントを契機とする効果・マーカーの失効と、それが発行したイベントの処理。 */
  withinRemoval(origin: string, run: () => void): void {
    this.removalDepth += 1;
    try {
      assertWithinLimit(
        checkEffectRuntimeCounterDepth(this.removalDepth, this.limits),
        `${origin} self-triggering recursion exceeded ${this.limits.maxEffectRuntimeCounterDepth} rounds; the definition likely re-triggers itself from the events its own removal causes`,
      );
      run();
    } finally {
      this.removalDepth -= 1;
    }
  }
}

function assertWithinLimit(check: PassiveChainLimitCheck, detail?: string): void {
  if (!check.ok) {
    throw new ResolutionLimitExceededError(check.reason, detail);
  }
}
