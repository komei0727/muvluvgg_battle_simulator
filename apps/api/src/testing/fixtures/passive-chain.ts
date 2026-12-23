import {
  createEmptyPassiveActivationGuard,
  type PassiveActivationGuard,
} from "../../domain/battle/triggering/passive-activation-guard.js";
import {
  PendingOpportunityFrame,
  type ActivationOpportunity,
} from "../../domain/battle/triggering/activation-opportunity.js";
import type { CandidateDiagnosticScope } from "../../domain/battle/triggering/candidate-diagnostic-scope.js";
import type {
  MemoryCandidate,
  MemoryCandidateGroup,
} from "../../domain/battle/triggering/memory-candidate.js";
import type {
  PassiveCandidate,
  PassiveCandidateGroup,
} from "../../domain/battle/triggering/passive-candidate.js";
import {
  PassiveChainResolver,
  type OpportunityRoute,
  type PassiveChainDependencies,
} from "../../domain/battle/triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../../domain/battle/triggering/trigger-event.js";
import type { CandidateDispatch } from "../../domain/battle/triggering/trigger-requirements.js";
import type {
  PassiveChainLimits,
  PassiveChainLimitViolationReason,
} from "../../domain/battle/model/passive-chain-limits.js";
import {
  ResolutionExecutionGuard,
  ResolutionLimitExceededError,
} from "../../domain/battle/model/resolution-execution-guard.js";

/**
 * `PassiveChainResolver`だけを検証するための依存。状態更新を行わず、候補検出を固定値で返す。
 * `processEvent`の組み立てと、上限超過の例外から結果への変換は、この固定具が受け持つ。
 */
export interface StubbedChainDependencies extends Omit<
  PassiveChainDependencies,
  "processEvent" | "executionGuard" | "reconfirmMemoryCandidate" | "activateMemory"
> {
  readonly detectCandidates: (
    event: RecordedTriggerEvent,
    dispatch: CandidateDispatch,
  ) => PassiveCandidateGroup;
  readonly detectMemoryCandidates?: (event: RecordedTriggerEvent) => MemoryCandidateGroup;
  readonly reconfirmMemoryCandidate?: (
    candidate: MemoryCandidate,
    event: RecordedTriggerEvent,
  ) => boolean;
  readonly activateMemory?: PassiveChainDependencies["activateMemory"];
  readonly limits: PassiveChainLimits;
  readonly diagnostics?: CandidateDiagnosticScope;
}

export type StubbedChainResult =
  | {
      readonly ok: true;
      readonly activationGuard: PassiveActivationGuard;
      readonly interruptedCandidates: readonly PassiveCandidate[];
    }
  | { readonly ok: false; readonly reason: PassiveChainLimitViolationReason };

const IMMEDIATE_ROUTE: OpportunityRoute = { scope: "CHAIN", frameFor: () => undefined };

/** `event`1件を直ちに解決する。 */
export function resolvePassiveChain(
  event: RecordedTriggerEvent,
  guard: PassiveActivationGuard,
  deps: StubbedChainDependencies,
): StubbedChainResult {
  return run(guard, deps, (resolver) => resolver.resolveEvent(event, IMMEDIATE_ROUTE));
}

/** 1回の攻撃の攻撃前観測を、1つの発動機会として解決する。 */
export function resolvePreAttackObservations(
  events: readonly RecordedTriggerEvent[],
  guard: PassiveActivationGuard,
  deps: StubbedChainDependencies,
): StubbedChainResult {
  return run(guard, deps, (resolver) =>
    resolver.resolvePreAttackObservations(events, IMMEDIATE_ROUTE),
  );
}

/** 保留済みの発動機会を登録順に解決する。 */
export function resolvePendingOpportunities(
  opportunities: readonly ActivationOpportunity[],
  guard: PassiveActivationGuard,
  deps: StubbedChainDependencies,
): StubbedChainResult {
  const frame = new PendingOpportunityFrame();
  for (const opportunity of opportunities) {
    frame.register(opportunity);
  }
  return run(guard, deps, (resolver) => resolver.drain(frame));
}

function run(
  guard: PassiveActivationGuard = createEmptyPassiveActivationGuard(),
  deps: StubbedChainDependencies,
  resolve: (resolver: PassiveChainResolver) => void,
): StubbedChainResult {
  const {
    detectCandidates,
    detectMemoryCandidates,
    reconfirmMemoryCandidate,
    activateMemory,
    limits,
    ...rest
  } = deps;
  const resolver = new PassiveChainResolver(
    {
      ...rest,
      processEvent: (event, { dispatch }) => ({
        event,
        candidates: detectCandidates(event, dispatch),
        memoryCandidates: detectMemoryCandidates?.(event) ?? [],
      }),
      reconfirmMemoryCandidate: (candidate, event) =>
        reconfirmMemoryCandidate?.(candidate, event) === false
          ? { reason: "TRIGGER_NOT_MET" }
          : undefined,
      activateMemory:
        activateMemory ??
        (() => {
          throw new Error("activateMemory is required to resolve Memory candidates");
        }),
      executionGuard: new ResolutionExecutionGuard(limits),
    },
    guard,
  );
  try {
    resolve(resolver);
  } catch (error) {
    if (error instanceof ResolutionLimitExceededError) {
      return { ok: false, reason: error.reason };
    }
    throw error;
  }
  return {
    ok: true,
    activationGuard: resolver.activationGuard,
    interruptedCandidates: resolver.interruptedCandidates,
  };
}
