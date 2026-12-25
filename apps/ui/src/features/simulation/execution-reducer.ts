// Mirrors docs/ui-design/04_コンポーネント・状態管理設計.md §4-5 (ExecutionState,
// BattleSimulatorAction「submission*」slice) and §6 (state transition table).
import type {
  BattleSimulationRequest,
  BattleSimulationResponse,
  UiApiError,
} from "../../shared/api/api-contract.js";

// UI-CMP-013: 実行stateはモード（通常戦闘／戦術演習）ごとに分かれ、リクエストDTOも
// レスポンスDTOも異なる。遷移規則自体はモードに依らないため、DTOだけを型引数にする。
// 既定値は通常戦闘なので、既存の`ExecutionState`表記はそのまま通用する。
export interface ExecutionResponseLike {
  readonly battleId: string;
  readonly catalogRevision: string;
}

export interface SuccessfulExecutionSnapshot<
  TRequest = BattleSimulationRequest,
  TResponse extends ExecutionResponseLike = BattleSimulationResponse,
> {
  readonly executionId: string;
  readonly request: TRequest;
  readonly response: TResponse;
  readonly requestId?: string;
  readonly completedAt: number;
}

/**
 * `TSlotContext`はモード固有の送信時点の対応表。総力戦は編成ごとの対応表を要し、
 * 1編成ぶんの`*SlotKeys`では422の`/allyFormations/{i}/...`を逆引きできないため、
 * 形はモード側が決める。通常戦闘・戦術演習は使わない（`undefined`のまま）。
 */
export type ExecutionState<
  TRequest = BattleSimulationRequest,
  TResponse extends ExecutionResponseLike = BattleSimulationResponse,
  TSlotContext = undefined,
> =
  | { readonly status: "idle" }
  | {
      readonly status: "submitting";
      readonly executionId: string;
      readonly request: TRequest;
      readonly startedAt: number;
      // 送信時点のslot対応表(request-mapper.ts の allyUnitSlotKeys/
      // enemyUnitSlotKeys/allyMemorySlotKeys/enemyMemorySlotKeys)。failedへ
      // 引き継ぎ、422 violationsのJSON Pointerを現在のdraftではなく送信時の
      // slotへ対応づける(UI-API-004)。
      readonly allyUnitSlotKeys: readonly string[];
      readonly enemyUnitSlotKeys: readonly string[];
      readonly allyMemorySlotKeys: readonly string[];
      readonly enemyMemorySlotKeys: readonly string[];
      readonly allyGearSlotIndices: readonly (readonly number[])[];
      readonly enemyGearSlotIndices: readonly (readonly number[])[];
      readonly slotContext?: TSlotContext;
      readonly previousSuccess?: SuccessfulExecutionSnapshot<TRequest, TResponse>;
    }
  | {
      readonly status: "succeeded";
      readonly executionId: string;
      readonly request: TRequest;
      readonly response: TResponse;
      readonly requestId?: string;
      readonly completedAt: number;
    }
  | {
      readonly status: "failed";
      readonly executionId: string;
      readonly error: UiApiError;
      readonly requestId?: string;
      readonly allyUnitSlotKeys: readonly string[];
      readonly enemyUnitSlotKeys: readonly string[];
      readonly allyMemorySlotKeys: readonly string[];
      readonly enemyMemorySlotKeys: readonly string[];
      readonly allyGearSlotIndices: readonly (readonly number[])[];
      readonly enemyGearSlotIndices: readonly (readonly number[])[];
      readonly slotContext?: TSlotContext;
      readonly previousSuccess?: SuccessfulExecutionSnapshot<TRequest, TResponse>;
    }
  | {
      readonly status: "cancelled";
      readonly executionId: string;
      readonly previousSuccess?: SuccessfulExecutionSnapshot<TRequest, TResponse>;
    };

export type ExecutionAction<
  TRequest = BattleSimulationRequest,
  TResponse extends ExecutionResponseLike = BattleSimulationResponse,
  TSlotContext = undefined,
> =
  | {
      readonly type: "submissionStarted";
      readonly executionId: string;
      readonly request: TRequest;
      readonly startedAt: number;
      readonly allyUnitSlotKeys: readonly string[];
      readonly enemyUnitSlotKeys: readonly string[];
      readonly allyMemorySlotKeys: readonly string[];
      readonly enemyMemorySlotKeys: readonly string[];
      readonly allyGearSlotIndices: readonly (readonly number[])[];
      readonly enemyGearSlotIndices: readonly (readonly number[])[];
      readonly slotContext?: TSlotContext;
    }
  | {
      readonly type: "submissionSucceeded";
      readonly executionId: string;
      readonly response: TResponse;
      readonly requestId?: string;
      readonly completedAt: number;
    }
  | {
      readonly type: "submissionFailed";
      readonly executionId: string;
      readonly error: UiApiError;
      readonly requestId?: string;
    }
  | { readonly type: "submissionCancelled"; readonly executionId: string };

export function createInitialExecutionState<
  TRequest,
  TResponse extends ExecutionResponseLike,
  TSlotContext = undefined,
>(): ExecutionState<TRequest, TResponse, TSlotContext> {
  return { status: "idle" };
}

// The snapshot currently on screen: a fresh success, or one carried forward
// through a rerun that is submitting/failed/cancelled (UI-UC-005, UI-CMP-003).
function currentSuccessSnapshot<TRequest, TResponse extends ExecutionResponseLike, TSlotContext>(
  state: ExecutionState<TRequest, TResponse, TSlotContext>,
): SuccessfulExecutionSnapshot<TRequest, TResponse> | undefined {
  switch (state.status) {
    case "succeeded":
      return {
        executionId: state.executionId,
        request: state.request,
        response: state.response,
        completedAt: state.completedAt,
        ...(state.requestId !== undefined ? { requestId: state.requestId } : {}),
      };
    case "submitting":
    case "failed":
    case "cancelled":
      return state.previousSuccess;
    case "idle":
      return undefined;
  }
}

export function executionReducer<
  TRequest,
  TResponse extends ExecutionResponseLike,
  TSlotContext = undefined,
>(
  state: ExecutionState<TRequest, TResponse, TSlotContext>,
  action: ExecutionAction<TRequest, TResponse, TSlotContext>,
): ExecutionState<TRequest, TResponse, TSlotContext> {
  switch (action.type) {
    case "submissionStarted": {
      const previousSuccess = currentSuccessSnapshot(state);
      return {
        status: "submitting",
        executionId: action.executionId,
        request: action.request,
        startedAt: action.startedAt,
        allyUnitSlotKeys: action.allyUnitSlotKeys,
        enemyUnitSlotKeys: action.enemyUnitSlotKeys,
        allyMemorySlotKeys: action.allyMemorySlotKeys,
        enemyMemorySlotKeys: action.enemyMemorySlotKeys,
        allyGearSlotIndices: action.allyGearSlotIndices,
        enemyGearSlotIndices: action.enemyGearSlotIndices,
        ...(action.slotContext !== undefined ? { slotContext: action.slotContext } : {}),
        ...(previousSuccess !== undefined ? { previousSuccess } : {}),
      };
    }
    case "submissionSucceeded": {
      if (state.status !== "submitting" || state.executionId !== action.executionId) {
        return state;
      }
      return {
        status: "succeeded",
        executionId: action.executionId,
        request: state.request,
        response: action.response,
        completedAt: action.completedAt,
        ...(action.requestId !== undefined ? { requestId: action.requestId } : {}),
      };
    }
    case "submissionFailed": {
      if (state.status !== "submitting" || state.executionId !== action.executionId) {
        return state;
      }
      return {
        status: "failed",
        executionId: action.executionId,
        error: action.error,
        allyUnitSlotKeys: state.allyUnitSlotKeys,
        enemyUnitSlotKeys: state.enemyUnitSlotKeys,
        allyMemorySlotKeys: state.allyMemorySlotKeys,
        enemyMemorySlotKeys: state.enemyMemorySlotKeys,
        allyGearSlotIndices: state.allyGearSlotIndices,
        enemyGearSlotIndices: state.enemyGearSlotIndices,
        ...(state.slotContext !== undefined ? { slotContext: state.slotContext } : {}),
        ...(action.requestId !== undefined ? { requestId: action.requestId } : {}),
        ...(state.previousSuccess !== undefined ? { previousSuccess: state.previousSuccess } : {}),
      };
    }
    case "submissionCancelled": {
      if (state.status !== "submitting" || state.executionId !== action.executionId) {
        return state;
      }
      return {
        status: "cancelled",
        executionId: action.executionId,
        ...(state.previousSuccess !== undefined ? { previousSuccess: state.previousSuccess } : {}),
      };
    }
  }
}

export function selectDisplayedSuccess<
  TRequest,
  TResponse extends ExecutionResponseLike,
  TSlotContext = undefined,
>(
  state: ExecutionState<TRequest, TResponse, TSlotContext>,
): SuccessfulExecutionSnapshot<TRequest, TResponse> | undefined {
  return currentSuccessSnapshot(state);
}

// Deep-equality on the wire request is sufficient: buildBattleSimulationRequest
// produces stable key order and sorted arrays for the same draft
// (request-mapper.ts), so JSON.stringify is a safe structural comparison.
export function selectIsResultDirty<TRequest>(
  latestRequest: TRequest,
  displayedSuccessRequest: TRequest | undefined,
): boolean {
  if (displayedSuccessRequest === undefined) {
    return false;
  }
  return JSON.stringify(latestRequest) !== JSON.stringify(displayedSuccessRequest);
}

// Issue #96 受け入れ条件「Catalog revision不一致時に再取得・再選択を促す」。
// Catalog GETと戦闘POSTの間にサーバー側Catalogが切り替わった場合、
// definitionIdがまだ新Catalogに存在すればDEFINITION_NOT_FOUNDにならず成功
// responseが返る。その場合でも、保持中のCatalog(表示名・選択可否の解決元)
// とresponse.catalogRevisionが異なるなら、その結果は今表示しているCatalog
// と矛盾するため成功結果として表示してはならない。
//
// catalogRevisionがundefined(catalog.status !== "ready"、つまり再読込中・
// 再読込失敗後を含む)の場合もmismatch扱いにする——一度不一致を検出した後、
// 再読込がpending/failedの間だけ判定がfalseへ戻ると、確認が取れていない
// 古い結果が一時的に再表示されてしまう。
export function selectIsCatalogRevisionMismatch(
  displayedSuccess: { readonly response: ExecutionResponseLike } | undefined,
  catalogRevision: string | undefined,
): boolean {
  if (displayedSuccess === undefined) {
    return false;
  }
  return displayedSuccess.response.catalogRevision !== catalogRevision;
}

/**
 * 前回の成功を持ち越さない写し。実行のたびに別の試行を指す表示（統計からの再生）では、
 * 前回の成功は同じ条件のやり直しではなく、別の試行の結果である。
 */
export function withoutPreviousSuccess<TRequest, TResponse extends ExecutionResponseLike, TSlots>(
  state: ExecutionState<TRequest, TResponse, TSlots>,
): ExecutionState<TRequest, TResponse, TSlots> {
  if (!("previousSuccess" in state)) {
    return state;
  }
  const { previousSuccess: _previousSuccess, ...rest } = state;
  return rest;
}
