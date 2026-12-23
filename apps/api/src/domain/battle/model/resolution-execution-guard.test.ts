import { describe, expect, it } from "vitest";
import { ExecutionGuardExceededError } from "../../shared/errors.js";
import {
  ResolutionExecutionGuard,
  type ResolutionLimitExceededError,
} from "./resolution-execution-guard.js";

const LIMITS = { maxPassiveDepth: 2, maxEffectsPerScope: 3, maxEffectRuntimeCounterDepth: 2 };

function reasonOf(run: () => void): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ExecutionGuardExceededError);
    return (error as ResolutionLimitExceededError).reason;
  }
}

describe("ResolutionExecutionGuard (決定B8)", () => {
  it("UT-GUARD-016 [R-ATM-02]: 効果解決数は発動機会の出入りで減らず、累積で上限を超えた1件目に通知する", () => {
    const guard = new ResolutionExecutionGuard(LIMITS);

    guard.withinOpportunity(() => {
      guard.countResolvedEffect();
      guard.countResolvedEffect();
    });
    guard.withinOpportunity(() => guard.countResolvedEffect());

    expect(reasonOf(() => guard.countResolvedEffect())).toBe("MAX_EFFECTS_PER_SCOPE_EXCEEDED");
  });

  it("UT-GUARD-017 [R-ATM-02]: 発動機会の深度は入れ子だけで増え、戻ると減る", () => {
    const guard = new ResolutionExecutionGuard(LIMITS);
    const nest = (levels: number): void =>
      guard.withinOpportunity(() => (levels > 1 ? nest(levels - 1) : undefined));

    for (let sibling = 0; sibling < 5; sibling += 1) {
      nest(2);
    }
    expect(reasonOf(() => nest(3))).toBe("MAX_PASSIVE_DEPTH_EXCEEDED");
    // 上限超過で抜けた後も深度は元へ戻る。
    expect(reasonOf(() => nest(2))).toBeUndefined();
  });

  it("UT-GUARD-018 [R-EFF-11]: カウンター更新・失効・発動機会の深度を互いに合算しない", () => {
    const guard = new ResolutionExecutionGuard(LIMITS);

    expect(
      reasonOf(() =>
        guard.withinOpportunity(() =>
          guard.withinOpportunity(() =>
            guard.withinCounterUpdate(() =>
              guard.withinCounterUpdate(() =>
                guard.withinRemoval("expiration.conditions", () =>
                  guard.withinRemoval("expiration.conditions", () => undefined),
                ),
              ),
            ),
          ),
        ),
      ),
    ).toBeUndefined();
    const nestCounter = (levels: number): void =>
      guard.withinCounterUpdate(() => (levels > 1 ? nestCounter(levels - 1) : undefined));
    expect(() => nestCounter(3)).toThrow(/RuntimeCounterChanged self-triggering recursion/);
  });

  it("UT-GUARD-019 [R-EFF-08]: 失効の自己再生成は、発行元の定義名を添えて通知する", () => {
    const guard = new ResolutionExecutionGuard(LIMITS);
    const nest = (levels: number): void =>
      guard.withinRemoval("removeOnSourceDefeated", () =>
        levels > 1 ? nest(levels - 1) : undefined,
      );

    expect(() => nest(3)).toThrow(/removeOnSourceDefeated self-triggering recursion exceeded 2/);
  });
});
