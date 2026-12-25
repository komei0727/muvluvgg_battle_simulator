import { ApplicationError } from "../contracts/application-error.js";
import { toBattleLogEvents, type BattleLogEvent } from "../observation/battle-log-event.js";
import { projectEventsForLogLevel } from "../observation/battle-log-projection.js";
import { buildBattleObservation, type StateTransition } from "../observation/battle-observation.js";
import {
  projectUnitBattleSummaries,
  type UnitBattleSummary,
} from "../observation/unit-battle-summary-projector.js";
import type { LogLevel } from "./simulate-battle-command.js";
import type {
  BattleResultSnapshot,
  BattleStateSnapshot,
  BattleUnitRosterEntry,
} from "../../domain/battle/lifecycle/battle-state-snapshot.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import {
  reduceStateDeltas,
  sameChargeState,
  sameEffectSnapshot,
  sameMarkerSnapshot,
} from "../../domain/battle/events/state-delta-reducer.js";
import {
  isCombinedExerciseBattleResult,
  isExerciseBattleResult,
  isTotalWarBattleResult,
  type CombinedExerciseBattleResultSnapshot,
  type CooldownState,
  type EffectSnapshot,
  type FormationsStateSnapshot,
  type MarkerSnapshot,
  type TotalWarBattleResultSnapshot,
} from "../../domain/battle/events/state-delta.js";
import type {
  BattleOutcome,
  CompletionReason,
} from "../../domain/battle/outcome/victory-policy.js";
import type { ExerciseCompletionReason } from "../../domain/battle/outcome/exercise-end-policy.js";
import type { TotalWarOutcome } from "../../domain/battle/outcome/total-war-end-policy.js";
import {
  closeStageHistory,
  startStageHistory,
  type TotalWarStage,
  type TotalWarStageRecord,
} from "../../domain/battle/model/total-war-stages.js";
import type { CombinedExerciseStage } from "../../domain/battle/model/combined-exercise-stages.js";
import type { CombatStats } from "../../domain/battle/model/starting-combat-stats.js";
import type {
  EncounterId,
  SkillDefinitionId,
  UnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { DomainValidationError } from "../../domain/shared/errors.js";
import type { BattleId, BattleUnitId } from "../../domain/shared/ids.js";

/** `09_アプリケーション設計.md`「SimulateBattleResult」と同じトップレベル形。 */
export interface SimulateBattleResult {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly outcome: BattleOutcome;
  readonly completionReason: CompletionReason;
  readonly completedTurn: number;
  readonly initialState: BattleStateSnapshot;
  /**
   * `SUMMARY`では省略する（`10_API設計.md`「公開レベル」）。表示に要る最終HP・
   * 戦闘状態は`unitSummaries`が運ぶ。内部の整合性検証はレベルに関係なく最終状態を
   * 使って全量で行うため、ここが`undefined`でも検証が緩むことはない。
   */
  readonly finalState: BattleStateSnapshot | undefined;
  /** `SUMMARY`では空。 */
  readonly events: readonly BattleLogEvent[];
  /** `SUMMARY`では空（`10_API設計.md`「公開レベル」）。 */
  readonly stateTransitions: readonly StateTransition[];
  /** ユニット別の戦闘集計。公開レベルによる間引き前の全イベントから投影し、全レベルで返す。 */
  readonly unitSummaries: readonly UnitBattleSummary[];
  /** `10_API設計.md`「BattleUnitStateResponse」の静的項目。Response Mapperが可変状態と合成する。 */
  readonly unitRoster: readonly BattleUnitRosterEntry[];
}

/** `09_アプリケーション設計.md`「SimulateTacticalExerciseResult」のブレイク履歴1件（R-TEX-10 #2）。 */
export interface ExerciseBreak {
  readonly breakNumber: number;
  readonly turnNumber: number;
  readonly cumulativeScoreAtBreak: number;
  /**
   * R-TEX-03 #2の発生源そのもの（参加枠単位）。R-FRM-03により同じ`UnitDefinitionId`を
   * 同一陣営へ複数指定できるため、どの参加枠が起こしたブレイクかは定義IDからは
   * 決まらない。`sourceUnitDefinitionId`と同じ条件で省略する。
   */
  readonly sourceUnitId?: BattleUnitId;
  /**
   * R-TEX-03 #2の発生源をユニット定義IDへ解決したもの。メモリー由来の継続ダメージ
   * のように発生源ユニットを持たないブレイクでは省略する（R-MEM-04）。
   */
  readonly sourceUnitDefinitionId?: UnitDefinitionId;
}

/**
 * `09_アプリケーション設計.md`「SimulateTacticalExerciseResult」。勝敗（`outcome`）を
 * 持たず、総スコア・ブレイク回数・ブレイク履歴を持つ（R-TEX-10 #1）。
 */
export interface SimulateTacticalExerciseResult {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly completionReason: ExerciseCompletionReason;
  readonly completedTurn: number;
  readonly totalScore: number;
  readonly breakCount: number;
  readonly breaks: readonly ExerciseBreak[];
  readonly initialState: BattleStateSnapshot;
  /** `SimulateBattleResult.finalState`と同じ規約。`SUMMARY`では省略する。 */
  readonly finalState: BattleStateSnapshot | undefined;
  /** `SUMMARY`では空。 */
  readonly events: readonly BattleLogEvent[];
  /** `SUMMARY`では空。 */
  readonly stateTransitions: readonly StateTransition[];
  /** ユニット別の戦闘集計。通常戦闘と同じ形・同じ投影元（間引き前の全イベント）。 */
  readonly unitSummaries: readonly UnitBattleSummary[];
  /** `10_API設計.md`「BattleUnitStateResponse」の静的項目。Response Mapperが可変状態と合成する。 */
  readonly unitRoster: readonly BattleUnitRosterEntry[];
}

/**
 * `10_API設計.md`「TotalWarUnitRosterResponse」のうち、集約とイベント列から決まる項目。
 * `deployed`は最終状態に居るか（盤面へ一度でも加わったか）で決まり、`SUMMARY`で
 * `finalState`を省略しても失われないよう、ここで確定させる。
 */
export interface TotalWarUnitRosterEntry extends BattleUnitRosterEntry {
  readonly formationNumber: number;
  /** R-TWR-02: 再登場ユニットとして基礎値補正を受けたか。 */
  readonly reappearance: boolean;
  readonly deployed: boolean;
}

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarResult」。`initialState`は1番目の編成の
 * ユニットだけを含み、全編成のユニットは`unitRoster`・`unitSummaries`が運ぶ。
 */
export interface SimulateTotalWarResult {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly outcome: TotalWarOutcome;
  readonly completionReason: CompletionReason;
  readonly completedTurn: number;
  readonly stages: readonly TotalWarStage[];
  readonly defeatedFormationCounts: { readonly ally: number; readonly enemy: number };
  readonly initialState: BattleStateSnapshot;
  /** `SimulateBattleResult.finalState`と同じ規約。`SUMMARY`では省略する。 */
  readonly finalState: BattleStateSnapshot | undefined;
  /** `SUMMARY`では空。 */
  readonly events: readonly BattleLogEvent[];
  /** `SUMMARY`では空。 */
  readonly stateTransitions: readonly StateTransition[];
  /** 全編成の全ユニットのユニット別集計。出撃しなかったユニットは集計値0。 */
  readonly unitSummaries: readonly UnitBattleSummary[];
  /** 全編成の全ユニット。公開レベルに依存せず返す。 */
  readonly unitRoster: readonly TotalWarUnitRosterEntry[];
}

/** `09_アプリケーション設計.md`「SimulateCombinedExerciseResult」のブレイク履歴1件（R-CEX-07 #5）。 */
export interface CombinedExerciseBreak extends ExerciseBreak {
  /** ブレイクした時点で出撃中だった味方の編成番号。 */
  readonly formationNumber: number;
  readonly overkillDamage: number;
}

/** 取り巻きの撃破履歴1件（R-CEX-07 #7）。 */
export interface CombinedExerciseEscortDefeat {
  readonly battleUnitId: BattleUnitId;
  readonly unitDefinitionId: UnitDefinitionId;
  readonly turnNumber: number;
  /** 撃破した時点で出撃中だった味方の編成番号。 */
  readonly formationNumber: number;
}

/**
 * `10_API設計.md`「CombinedExerciseUnitRosterResponse」のうち、集約とユースケースから決まる項目。
 * 全編成が必ず出撃するため、総力戦の`deployed`にあたる項目は持たない。
 */
export interface CombinedExerciseUnitRosterEntry extends BattleUnitRosterEntry {
  readonly formationNumber: number;
  /** R-CEX-02 #1: 登場回数（1～3）。敵は常に1。 */
  readonly appearanceNumber: number;
  readonly boss: boolean;
}

/**
 * `09_アプリケーション設計.md`「SimulateCombinedExerciseResult」。勝敗を持たず（R-CEX-07 #4）、
 * スコアとブレイクの内訳を編成ごとに持つ。
 */
export interface SimulateCombinedExerciseResult {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly encounterId: EncounterId;
  readonly bossBattleUnitId: BattleUnitId;
  readonly completionReason: ExerciseCompletionReason;
  readonly completedTurn: number;
  readonly totalScore: number;
  readonly breakCount: number;
  readonly breaks: readonly CombinedExerciseBreak[];
  readonly stages: readonly CombinedExerciseStage[];
  readonly escortDefeats: readonly CombinedExerciseEscortDefeat[];
  /** 味方の1番目の編成と、敵の全ユニット。 */
  readonly initialState: BattleStateSnapshot;
  /** `SimulateBattleResult.finalState`と同じ規約。`SUMMARY`では省略する。 */
  readonly finalState: BattleStateSnapshot | undefined;
  /** `SUMMARY`では空。 */
  readonly events: readonly BattleLogEvent[];
  /** `SUMMARY`では空。 */
  readonly stateTransitions: readonly StateTransition[];
  readonly unitSummaries: readonly UnitBattleSummary[];
  /** 味方の全編成と敵の全ユニット。公開レベルに依存せず返す。 */
  readonly unitRoster: readonly CombinedExerciseUnitRosterEntry[];
}

interface AssembleResultInputBase {
  readonly battleId: BattleId;
  readonly catalogRevision: string;
  readonly logLevel: LogLevel;
  readonly initialState: BattleStateSnapshot;
  readonly finalState: BattleStateSnapshot;
  readonly events: readonly BattleDomainEvent[];
  readonly unitRoster: readonly BattleUnitRosterEntry[];
}

export interface AssembleSimulationResultInput extends AssembleResultInputBase {
  readonly result: {
    readonly outcome: BattleOutcome;
    readonly completionReason: CompletionReason;
    readonly completedTurn: number;
  };
}

export interface AssembleTotalWarResultInput extends AssembleResultInputBase {
  readonly result: TotalWarBattleResultSnapshot;
  /**
   * R-TWR-02: 再登場ユニットの参加枠。補正は生成時に基本値へ織り込まれ、集約にもイベントにも
   * 「補正を受けた」という事実が残らないため、判定したユースケースから受け取る。
   */
  readonly reappearanceBattleUnitIds: ReadonlySet<BattleUnitId>;
}

export interface AssembleTacticalExerciseResultInput extends AssembleResultInputBase {
  readonly result: {
    readonly completionReason: ExerciseCompletionReason;
    readonly completedTurn: number;
    readonly totalScore: number;
    readonly breakCount: number;
  };
}

export interface AssembleCombinedExerciseResultInput extends AssembleResultInputBase {
  readonly result: CombinedExerciseBattleResultSnapshot;
  readonly encounterId: EncounterId;
  readonly bossBattleUnitId: BattleUnitId;
  /** 味方の参加枠ごとの登場回数。補正と同じく、生成したユースケースだけが知っている。 */
  readonly appearanceNumbers: ReadonlyMap<BattleUnitId, number>;
}

/**
 * `unit`/`remaining`/`setActionId`/`setTurnNumber`を比較する。いずれも独立Reducerが
 * `StateDelta`だけから復元できる項目（`setActionId`/`setTurnNumber`は`CooldownStarted`
 * のdeltaが運び、以降の変更でReducerが保持する。`state-delta.ts`の`UnitStateDelta.cooldowns`
 * コメント参照）。
 */
function cooldownStatesEqual(
  a: Readonly<Record<SkillDefinitionId, CooldownState>> | undefined,
  b: Readonly<Record<SkillDefinitionId, CooldownState>> | undefined,
): boolean {
  const aEntries = Object.entries(a ?? {}) as [SkillDefinitionId, CooldownState][];
  const bCooldowns = b ?? {};
  if (aEntries.length !== Object.keys(bCooldowns).length) {
    return false;
  }
  return aEntries.every(([skillDefinitionId, state]) => {
    const other = bCooldowns[skillDefinitionId];
    return (
      other !== undefined &&
      state.unit === other.unit &&
      state.remaining === other.remaining &&
      state.setActionId === other.setActionId &&
      state.setTurnNumber === other.setTurnNumber
    );
  });
}

/**
 * R-EFF-01: 個別管理される効果インスタンス配列を、付与順（挿入順）どおりに
 * 比較する。`toEffectSnapshot`/独立Reducerの`applyEffectDeltas`はどちらも
 * 常に付与順を保つため、順序の違いも復元不一致として検出する。
 */
function effectsEqual(
  a: readonly EffectSnapshot[] | undefined,
  b: readonly EffectSnapshot[] | undefined,
): boolean {
  const aEffects = a ?? [];
  const bEffects = b ?? [];
  if (aEffects.length !== bEffects.length) {
    return false;
  }
  return aEffects.every((effect, index) => sameEffectSnapshot(effect, bEffects[index]));
}

/**
 * R-EFF-10: `effectsEqual`と同じ「付与順どおりの比較」を`MarkerState`へ適用する
 * （`unitSnapshotsEqual`がMarkerを比較しないと、Marker deltaの欠落・誤更新が
 * あっても独立Reducer復元の不一致として検出できない）。
 */
function markersEqual(
  a: readonly MarkerSnapshot[] | undefined,
  b: readonly MarkerSnapshot[] | undefined,
): boolean {
  const aMarkers = a ?? [];
  const bMarkers = b ?? [];
  if (aMarkers.length !== bMarkers.length) {
    return false;
  }
  return aMarkers.every((marker, index) => sameMarkerSnapshot(marker, bMarkers[index]));
}

/**
 * R-STA-04の2層（実効値`combatStats`と基礎値`baseCombatStats`）をフィールド単位で
 * 比較する。どちらも独立Reducerが差分から復元する可変状態であり、比較から外すと
 * R-TEX-04のブレイク強化（`UnitRevived`が所有する`units.<id>.baseCombatStats`／
 * `combatStats`差分）の欠落・誤更新を状態復元検証がすり抜ける。
 */
function combatStatsEqual(a: CombatStats, b: CombatStats): boolean {
  return (Object.keys(a) as (keyof CombatStats)[]).every((field) => a[field] === b[field]);
}

function unitSnapshotsEqual(
  a: BattleStateSnapshot["units"][BattleUnitId],
  b: BattleStateSnapshot["units"][BattleUnitId],
): boolean {
  return (
    a.combatStatus === b.combatStatus &&
    a.hp === b.hp &&
    a.ap === b.ap &&
    a.pp === b.pp &&
    a.extraGauge === b.extraGauge &&
    combatStatsEqual(a.combatStats, b.combatStats) &&
    combatStatsEqual(a.baseCombatStats, b.baseCombatStats) &&
    cooldownStatesEqual(a.cooldowns, b.cooldowns) &&
    sameChargeState(a.charge, b.charge) &&
    effectsEqual(a.effects, b.effects) &&
    markersEqual(a.markers, b.markers)
  );
}

/**
 * 通常戦闘は勝敗・終了理由・終了ターン、戦術演習は終了理由・終了ターン・総スコア・
 * ブレイク回数（R-TEX-10 #1）、総力戦は勝敗・終了理由・終了ターンに加えて撃破された
 * 編成数と戦闘履歴（R-TWR-06 #4）、複合戦術演習は演習の項目に加えて編成別成績（R-CEX-07 #6）を
 * 比較する。演習では総スコアの比較そのものが、独立
 * Reducerで復元した結果と最終状態の累計スコアの一致（R-TEX-10 #3）の検証になる。
 */
function resultsEqual(
  a: BattleResultSnapshot | undefined,
  b: BattleResultSnapshot | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  if (a.completionReason !== b.completionReason || a.completedTurn !== b.completedTurn) {
    return false;
  }
  if (isExerciseBattleResult(a)) {
    return (
      isExerciseBattleResult(b) && a.totalScore === b.totalScore && a.breakCount === b.breakCount
    );
  }
  if (isCombinedExerciseBattleResult(a) || isCombinedExerciseBattleResult(b)) {
    return (
      isCombinedExerciseBattleResult(a) &&
      isCombinedExerciseBattleResult(b) &&
      a.totalScore === b.totalScore &&
      a.breakCount === b.breakCount &&
      JSON.stringify(a.stages) === JSON.stringify(b.stages)
    );
  }
  if (isExerciseBattleResult(b) || a.outcome !== b.outcome) {
    return false;
  }
  if (isTotalWarBattleResult(a) || isTotalWarBattleResult(b)) {
    return (
      isTotalWarBattleResult(a) &&
      isTotalWarBattleResult(b) &&
      a.defeatedFormationCounts.ally === b.defeatedFormationCounts.ally &&
      a.defeatedFormationCounts.enemy === b.defeatedFormationCounts.enemy &&
      JSON.stringify(a.stages) === JSON.stringify(b.stages)
    );
  }
  return true;
}

/**
 * R-TWR-03・R-TWR-04: 総力戦の編成状態を比較する。`FormationDeployed`／`FormationDefeated`の
 * 差分の欠落は、ユニットの状態だけを比べても検出できない（出撃中の編成番号だけが食い違う）。
 */
function formationsEqual(
  a: FormationsStateSnapshot | undefined,
  b: FormationsStateSnapshot | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return (["ALLY", "ENEMY"] as const).every(
    (side) =>
      a[side].formationCount === b[side].formationCount &&
      a[side].activeFormationNumber === b[side].activeFormationNumber &&
      a[side].defeatedCount === b[side].defeatedCount,
  );
}

/** `status`/`currentTurn`/`units`/`result`/`exercise`/`formations`をキー順に依存せず比較する（独立Reducerによる復元結果の検証用）。 */
function statesEqual(a: BattleStateSnapshot, b: BattleStateSnapshot): boolean {
  if (
    a.status !== b.status ||
    a.currentTurn !== b.currentTurn ||
    !resultsEqual(a.result, b.result) ||
    a.exercise?.totalScore !== b.exercise?.totalScore ||
    a.exercise?.breakCount !== b.exercise?.breakCount ||
    !formationsEqual(a.formations, b.formations)
  ) {
    return false;
  }
  const aUnitIds = Object.keys(a.units) as BattleUnitId[];
  const bUnitIds = Object.keys(b.units) as BattleUnitId[];
  if (aUnitIds.length !== bUnitIds.length) {
    return false;
  }
  return aUnitIds.every((unitId) => {
    const bUnit = b.units[unitId];
    return bUnit !== undefined && unitSnapshotsEqual(a.units[unitId]!, bUnit);
  });
}

/**
 * 事前検証(preflight)通過後に発生した内部イベント・差分のバグ（`DomainValidationError`）
 * を`INTERNAL_INVARIANT_VIOLATION`へ変換して再送出する。`DomainValidationError`を
 * そのまま外側のcatchへ伝播させると`INVALID_COMMAND`（クライアント入力違反）へ
 * 誤変換されるため、ここで捕捉して変換する。
 */
function runOrConvertToInternalInvariant<T>(
  operation: () => T,
  describe: (message: string) => string,
): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        { reason: describe(error.message) },
      ]);
    }
    throw error;
  }
}

/**
 * `08_ドメインイベント.md`「状態バージョン」契約: 先頭のstateVersionBeforeは0、
 * 各要素はstateVersionAfter === stateVersionBefore + 1、前要素のAfterと次要素の
 * Beforeが一致する。欠番・逆順・重複したバージョンを検出する
 * （Reducerはdeltaの内容だけを見るため、この検証で別途担保する必要がある）。
 */
function assertStateVersionContinuity(stateTransitions: readonly StateTransition[]): void {
  let expectedBefore = 0;
  for (const [index, transition] of stateTransitions.entries()) {
    if (transition.stateVersionBefore !== expectedBefore) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `stateTransitions[${index}].stateVersionBefore (${transition.stateVersionBefore}) does not continue from the previous stateVersionAfter (expected ${expectedBefore}); a stateVersion is missing, duplicated, or out of order`,
        },
      ]);
    }
    if (transition.stateVersionAfter !== transition.stateVersionBefore + 1) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `stateTransitions[${index}].stateVersionAfter (${transition.stateVersionAfter}) is not stateVersionBefore + 1 (${transition.stateVersionBefore})`,
        },
      ]);
    }
    expectedBefore = transition.stateVersionAfter;
  }
}

/**
 * マイルストーンM3「最小戦闘縦切り」の`SimulationResultAssembler`。Battleの
 * 勝敗フィールドと、記録済みイベント列・初期/最終状態から`SimulateBattleResult`
 * （`09_アプリケーション設計.md`のトップレベル形）を組み立てる。`events`は
 * `logLevel`に応じて`projectEventsForLogLevel`で間引いたうえで、内部
 * `BattleDomainEvent`を公開`BattleLogEvent`（`10_API設計.md`
 * 「BattleLogEventResponse」: `type`は大文字スネークケース、`payload`は
 * `details`、`parentEventId`/`rootEventId`は`parentSequence`/`rootSequence`、
 * `stateDelta`は直接含めず`stateTransitionIndex`（`stateTransitions`配列の
 * 0始まりインデックス）で参照）へ変換する。`stateTransitions`
 * （状態復元に必要な全差分）は公開レベルに関わらず完全なまま返す
 * （「イベント公開レベルによって表示用イベントを間引いても、状態復元に必要な
 * 差分はstateTransitionsから失われない」）。
 *
 * 返却前に、`stateVersion`の連続性を検証したうえで、独立Reducerで
 * `initialState + stateTransitions`を復元し、与えられた`finalState`と一致する
 * ことを検証する（「全状態差分を独立Reducerで復元できる」）。また、`events`への
 * 変換（`parentSequence`/`rootSequence`解決）も、内部イベント間のダングリング
 * 参照（存在しない`parentEventId`/`rootEventId`）を検出する。これらはいずれも
 * 事前検証(preflight)通過後に発生した内部イベント・差分のバグを示す実装不変条件
 * 違反であり、`09_アプリケーション設計.md`のエラー分類に従い
 * `INTERNAL_INVARIANT_VIOLATION`として扱う（`runOrConvertToInternalInvariant`）。
 */
export function assembleSimulationResult(
  input: AssembleSimulationResultInput,
): SimulateBattleResult {
  const { observation, events, stateTransitions, finalState, unitSummaries } =
    buildVerifiedObservation(input);

  return {
    battleId: input.battleId,
    catalogRevision: input.catalogRevision,
    outcome: input.result.outcome,
    completionReason: input.result.completionReason,
    completedTurn: input.result.completedTurn,
    initialState: observation.initialState,
    finalState,
    events,
    stateTransitions,
    unitSummaries,
    unitRoster: input.unitRoster,
  };
}

/**
 * R-TEX-10 #2: ブレイク履歴を`UnitBroken`イベントから投影する。集約は累計スコアと
 * ブレイク回数だけを状態として持ち、履歴を保持しない。投影元は公開レベルによる
 * 間引き**前**の全イベント（`observation.events`）とする — `logLevel`を下げただけで
 * 演習結果のブレイク履歴が欠けることがあってはならないためである。
 */
function projectExerciseBreaks(
  events: readonly BattleDomainEvent[],
  unitRoster: readonly BattleUnitRosterEntry[],
): readonly ExerciseBreak[] {
  const definitionIdByUnitId = new Map(
    unitRoster.map((entry) => [entry.battleUnitId, entry.unitDefinitionId]),
  );
  const breaks: ExerciseBreak[] = [];
  for (const event of events) {
    if (event.eventType !== "UnitBroken") {
      continue;
    }
    const sourceUnitId = event.payload.sourceUnitId;
    // 発生源を持つのにロースターへ居ないのは組み立て側のバグである。省略へ落とすと
    // 「発生源ユニットを持たないブレイク」（メモリー由来）と区別が付かなくなり、
    // 誤った観測を正常な応答として返してしまうため、ここで失敗させる。
    if (sourceUnitId !== undefined && !definitionIdByUnitId.has(sourceUnitId)) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `UnitBroken carries a source unit (${sourceUnitId}) that the unit roster does not contain; the break history cannot resolve its definition id`,
        },
      ]);
    }
    const sourceUnitDefinitionId =
      sourceUnitId === undefined ? undefined : definitionIdByUnitId.get(sourceUnitId);
    breaks.push({
      breakNumber: event.payload.breakNumber,
      turnNumber: event.payload.turnNumber,
      cumulativeScoreAtBreak: event.payload.totalScore,
      ...(sourceUnitId !== undefined ? { sourceUnitId } : {}),
      ...(sourceUnitDefinitionId !== undefined ? { sourceUnitDefinitionId } : {}),
    });
  }
  return breaks;
}

/**
 * `09_アプリケーション設計.md`「SimulateTacticalExerciseResult」の組み立て。
 * `assembleSimulationResult`と同じ検証（`stateVersion`連続性、独立Reducerによる
 * `initialState` + 全差分 = `finalState`、イベント変換）を演習の差分種別
 * （`exercise.totalScore`／`exercise.breakCount`／`units.<id>.baseCombatStats`）
 * を含めて通したうえで、勝敗の代わりに総スコア・ブレイク回数・ブレイク履歴を返す。
 */
export function assembleTacticalExerciseResult(
  input: AssembleTacticalExerciseResultInput,
): SimulateTacticalExerciseResult {
  const { observation, events, stateTransitions, finalState, unitSummaries } =
    buildVerifiedObservation(input);

  return {
    battleId: input.battleId,
    catalogRevision: input.catalogRevision,
    completionReason: input.result.completionReason,
    completedTurn: input.result.completedTurn,
    totalScore: input.result.totalScore,
    breakCount: input.result.breakCount,
    breaks: projectExerciseBreaks(observation.events, input.unitRoster),
    initialState: observation.initialState,
    finalState,
    events,
    stateTransitions,
    unitSummaries,
    unitRoster: input.unitRoster,
  };
}

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarResult」: 戦闘履歴を`FormationDefeated`／
 * `FormationDeployed`（公開レベルによる間引き前）から投影する。集約が持つ正本と突き合わせ、
 * 編成の交代を記録し損ねたイベント列を正常な応答として返さないためである。
 *
 * 1つの出撃スコープで両陣営が出撃する場合（同時全滅、R-TWR-04 #4）も組み合わせは1つしか
 * 増えないため、まだ組み合わせを開いていないターンの出撃でだけ新しい組み合わせを開く。
 * 1ターン目は`BattleStarted`で始まり出撃イベントを持たないので、この判定と衝突しない。
 */
function projectTotalWarStages(
  events: readonly BattleDomainEvent[],
  completedTurn: number,
): readonly TotalWarStage[] {
  const stages: TotalWarStageRecord[] = [...startStageHistory()];
  for (const event of events) {
    const current = stages.at(-1)!;
    if (event.eventType === "FormationDefeated") {
      stages[stages.length - 1] = {
        ...current,
        endTurn: event.payload.turnNumber,
        defeatedSides: [...current.defeatedSides, event.payload.side],
      };
    } else if (event.eventType === "FormationDeployed") {
      const formationKey =
        event.payload.side === "ALLY" ? "allyFormationNumber" : "enemyFormationNumber";
      if (current.startTurn === event.payload.turnNumber) {
        stages[stages.length - 1] = { ...current, [formationKey]: event.payload.formationNumber };
      } else {
        stages.push({
          stageNumber: stages.length + 1,
          allyFormationNumber: current.allyFormationNumber,
          enemyFormationNumber: current.enemyFormationNumber,
          [formationKey]: event.payload.formationNumber,
          startTurn: event.payload.turnNumber,
          defeatedSides: [],
        });
      }
    }
  }
  return closeStageHistory(stages, completedTurn);
}

function stagesEqual(a: readonly TotalWarStage[], b: readonly TotalWarStage[]): boolean {
  return (
    a.length === b.length &&
    a.every((stage, index) => {
      const other = b[index]!;
      return (
        stage.stageNumber === other.stageNumber &&
        stage.allyFormationNumber === other.allyFormationNumber &&
        stage.enemyFormationNumber === other.enemyFormationNumber &&
        stage.startTurn === other.startTurn &&
        stage.endTurn === other.endTurn &&
        stage.defeatedSides.length === other.defeatedSides.length &&
        stage.defeatedSides.every((side, sideIndex) => side === other.defeatedSides[sideIndex])
      );
    })
  );
}

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarResult」の組み立て。他のモードと同じ検証
 * （`stateVersion`連続性、独立Reducerによる`initialState` + 全差分 = `finalState`）を、
 * 途中で加わったユニット（`addedUnits`）と編成状態（`formations.<side>.*`）を含めて通す。
 * `unitRoster`の`deployed`は最終状態に居るかで決める — 盤面へ加わったユニットは全滅しても
 * 状態から取り除かれないため（R-TWR-03 #8）、最終状態は出撃したことのある全ユニットを含む。
 */
export function assembleTotalWarResult(input: AssembleTotalWarResultInput): SimulateTotalWarResult {
  const { observation, events, stateTransitions, finalState, unitSummaries } =
    buildVerifiedObservation(input);

  const unitRoster = input.unitRoster.map((entry) => {
    if (entry.formationNumber === undefined) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `the total war unit roster has an entry without a formation number (${entry.battleUnitId})`,
        },
      ]);
    }
    return {
      ...entry,
      formationNumber: entry.formationNumber,
      reappearance: input.reappearanceBattleUnitIds.has(entry.battleUnitId),
      deployed: observation.finalState.units[entry.battleUnitId] !== undefined,
    };
  });

  const projectedStages = projectTotalWarStages(observation.events, input.result.completedTurn);
  if (!stagesEqual(projectedStages, input.result.stages)) {
    throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
      {
        reason:
          "the battle history held by the Battle aggregate does not match the one projected from FormationDefeated / FormationDeployed",
      },
    ]);
  }

  return {
    battleId: input.battleId,
    catalogRevision: input.catalogRevision,
    outcome: input.result.outcome,
    completionReason: input.result.completionReason,
    completedTurn: input.result.completedTurn,
    stages: input.result.stages,
    defeatedFormationCounts: input.result.defeatedFormationCounts,
    initialState: observation.initialState,
    finalState,
    events,
    stateTransitions,
    unitSummaries,
    unitRoster,
  };
}

/**
 * R-CEX-07 #6: 編成別成績を、間引き前のイベント列から組み立てる。交代した編成は`FormationEnded`、
 * 最後の編成は`BattleCompleted`が終わりを示す（最後の編成は`FormationEnded`を持たない）。出撃した
 * ターンは`FormationDeployed`、ブレイク回数は`UnitBroken`が持つ編成番号から数え、集約が持つ正本とは
 * 別の経路で求める。
 */
function projectCombinedExerciseStages(
  events: readonly BattleDomainEvent[],
  breaks: readonly CombinedExerciseBreak[],
): readonly CombinedExerciseStage[] {
  const breakCountOf = (formationNumber: number): number =>
    breaks.filter((entry) => entry.formationNumber === formationNumber).length;
  const stages: CombinedExerciseStage[] = [];
  let deployed = { formationNumber: 1, startTurn: 1 };
  for (const event of events) {
    if (event.eventType === "FormationDeployed" && event.payload.side === "ALLY") {
      deployed = {
        formationNumber: event.payload.formationNumber,
        startTurn: event.payload.turnNumber,
      };
    } else if (event.eventType === "FormationEnded") {
      const { endTurn, endReason, score } = event.payload;
      stages.push({
        ...deployed,
        endTurn,
        endReason,
        score,
        breakCount: breakCountOf(deployed.formationNumber),
      });
    } else if (event.eventType === "BattleCompleted" && "totalScore" in event.payload) {
      const { completedTurn, completionReason, totalScore } = event.payload;
      stages.push({
        ...deployed,
        endTurn: completedTurn,
        endReason: completionReason === "ALLY_DEFEATED" ? "DEFEATED" : "TURN_LIMIT_REACHED",
        score: totalScore - sumOf(stages, (stage) => stage.score),
        breakCount: breakCountOf(deployed.formationNumber),
      });
    }
  }
  return stages;
}

function sumOf<T>(items: readonly T[], valueOf: (item: T) => number): number {
  return items.reduce((total, item) => total + valueOf(item), 0);
}

function combinedExerciseStagesEqual(
  a: readonly CombinedExerciseStage[],
  b: readonly CombinedExerciseStage[],
): boolean {
  return (
    a.length === b.length &&
    a.every((stage, index) => {
      const other = b[index]!;
      return (
        stage.formationNumber === other.formationNumber &&
        stage.startTurn === other.startTurn &&
        stage.endTurn === other.endTurn &&
        stage.endReason === other.endReason &&
        stage.score === other.score &&
        stage.breakCount === other.breakCount
      );
    })
  );
}

/** R-CEX-07 #5: 戦術演習のブレイク履歴に、出撃中だった編成と超過ダメージを加える。 */
function projectCombinedExerciseBreaks(
  events: readonly BattleDomainEvent[],
  unitRoster: readonly BattleUnitRosterEntry[],
): readonly CombinedExerciseBreak[] {
  const breakEvents = events.filter((event) => event.eventType === "UnitBroken");
  return projectExerciseBreaks(events, unitRoster).map((entry, index) => {
    const { formationNumber, overkillDamage } = breakEvents[index]!.payload;
    if (formationNumber === undefined || overkillDamage === undefined) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `UnitBroken #${entry.breakNumber} of a combined exercise carries no formation number or overkill damage`,
        },
      ]);
    }
    return { ...entry, formationNumber, overkillDamage };
  });
}

/** R-CEX-07 #7: 倒された取り巻きを、その時点で出撃中だった編成とともに発生順に並べる。 */
function projectEscortDefeats(
  events: readonly BattleDomainEvent[],
  unitRoster: readonly CombinedExerciseUnitRosterEntry[],
): readonly CombinedExerciseEscortDefeat[] {
  const enemies = new Map(
    unitRoster
      .filter((entry) => entry.side === "ENEMY")
      .map((entry) => [entry.battleUnitId, entry.unitDefinitionId]),
  );
  const defeats: CombinedExerciseEscortDefeat[] = [];
  let formationNumber = 1;
  for (const event of events) {
    if (event.eventType === "FormationDeployed" && event.payload.side === "ALLY") {
      formationNumber = event.payload.formationNumber;
    } else if (event.eventType === "UnitDefeated") {
      const battleUnitId = event.payload.unitId;
      const unitDefinitionId = enemies.get(battleUnitId);
      if (unitDefinitionId !== undefined) {
        defeats.push({
          battleUnitId,
          unitDefinitionId,
          turnNumber: event.turnNumber,
          formationNumber,
        });
      }
    }
  }
  return defeats;
}

/**
 * `09_アプリケーション設計.md`「SimulateCombinedExerciseResult」の組み立て。他のモードと同じ検証に
 * 加え、編成別成績が、イベント列から組み立てた内容と、総スコア・ブレイク回数の合計の両方に
 * 一致することを確かめる。
 */
export function assembleCombinedExerciseResult(
  input: AssembleCombinedExerciseResultInput,
): SimulateCombinedExerciseResult {
  const { observation, events, stateTransitions, finalState, unitSummaries } =
    buildVerifiedObservation(input);
  const { completionReason, completedTurn, totalScore, breakCount, stages } = input.result;

  const unitRoster = input.unitRoster.map((entry) => {
    const appearanceNumber =
      entry.side === "ENEMY" ? 1 : input.appearanceNumbers.get(entry.battleUnitId);
    if (entry.formationNumber === undefined || appearanceNumber === undefined) {
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        {
          reason: `the combined exercise unit roster has an entry without a formation number or an appearance number (${entry.battleUnitId})`,
        },
      ]);
    }
    return {
      ...entry,
      formationNumber: entry.formationNumber,
      appearanceNumber,
      boss: entry.battleUnitId === input.bossBattleUnitId,
    };
  });

  const breaks = projectCombinedExerciseBreaks(observation.events, input.unitRoster);
  if (
    !combinedExerciseStagesEqual(projectCombinedExerciseStages(observation.events, breaks), stages)
  ) {
    throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
      {
        reason:
          "the formation results held by the Battle aggregate do not match the ones projected from FormationDeployed / FormationEnded / BattleCompleted",
      },
    ]);
  }
  if (
    sumOf(stages, (stage) => stage.score) !== totalScore ||
    sumOf(stages, (stage) => stage.breakCount) !== breakCount
  ) {
    throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
      {
        reason: `the formation results do not add up to the total score ${totalScore} and the break count ${breakCount}`,
      },
    ]);
  }

  return {
    battleId: input.battleId,
    catalogRevision: input.catalogRevision,
    encounterId: input.encounterId,
    bossBattleUnitId: input.bossBattleUnitId,
    completionReason,
    completedTurn,
    totalScore,
    breakCount,
    breaks,
    stages,
    escortDefeats: projectEscortDefeats(observation.events, unitRoster),
    initialState: observation.initialState,
    finalState,
    events,
    stateTransitions,
    unitSummaries,
    unitRoster,
  };
}

/**
 * 全モードに共通する検証と変換。`stateVersion`の連続性を検証したうえで、
 * 独立Reducerで`initialState + stateTransitions`を復元し、与えられた`finalState`と
 * 一致することを検証する。`events`への変換（`parentSequence`/`rootSequence`解決）も
 * 内部イベント間のダングリング参照を検出する。
 */
function buildVerifiedObservation(input: AssembleResultInputBase): {
  readonly observation: ReturnType<typeof buildBattleObservation>;
  readonly events: readonly BattleLogEvent[];
  readonly stateTransitions: readonly StateTransition[];
  readonly finalState: BattleStateSnapshot | undefined;
  readonly unitSummaries: readonly UnitBattleSummary[];
} {
  const observation = buildBattleObservation({
    initialState: input.initialState,
    finalState: input.finalState,
    events: input.events,
  });

  assertStateVersionContinuity(observation.stateTransitions);

  const restoredState = runOrConvertToInternalInvariant(
    () =>
      reduceStateDeltas(
        observation.initialState,
        observation.stateTransitions.map((transition) => transition.stateDelta),
      ),
    (message) => `the independent StateDelta Reducer rejected the recorded transitions: ${message}`,
  );
  if (!statesEqual(restoredState, observation.finalState)) {
    throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
      {
        reason:
          "initialState + stateTransitions (restored via the independent StateDelta Reducer) does not match finalState; a state-changing event is missing its stateDelta",
      },
    ]);
  }

  // 上の検証（`stateVersion`連続性・独立Reducer復元）はログレベルに関係なく
  // **全量**で行う。公開量を減らすのは検証を終えた後であり、`SUMMARY`だからと
  // いって内部矛盾の検出が緩むことはない。
  const isSummary = input.logLevel === "SUMMARY";

  return {
    observation,
    // `SUMMARY`は状態履歴を返さない。イベントを1件も返さない以上、差分だけ返しても
    // 対応する原因イベント（`causedBySequence`）を辿れず、この用途では読まれない。
    stateTransitions: isSummary ? [] : observation.stateTransitions,
    // `SUMMARY`は最終状態をキーごと省略する。表示に要る最終HP・戦闘状態は
    // `unitSummaries`が運ぶ（`initialState`はロースター解決のため維持する）。
    finalState: isSummary ? undefined : observation.finalState,
    // `breaks`（`projectExerciseBreaks`）と同じく、投影元は`projectEventsForLogLevel`を
    // 通す**前**の`observation.events`である。下の`events`と同じ列から投影すると
    // `SUMMARY`でダメージ・回復イベントが1件も残らず、集計値が警告なく0になる。
    unitSummaries: projectUnitBattleSummaries(
      observation.events,
      observation.finalState,
      input.unitRoster,
    ),
    events: runOrConvertToInternalInvariant(
      () =>
        toBattleLogEvents(
          projectEventsForLogLevel(observation.events, input.logLevel),
          observation.events,
          observation.stateTransitions,
        ),
      (message) => `BattleLogEvent conversion rejected the recorded events: ${message}`,
    ),
  };
}
