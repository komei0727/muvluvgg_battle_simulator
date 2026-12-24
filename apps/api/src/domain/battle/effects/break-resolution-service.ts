import {
  COMBAT_STAT_FIELDS,
  recalculateSingleCombatStatSteps,
} from "./combat-stat-recalculation-service.js";
import {
  planGroupRemovals,
  removeGroupMembersSteps,
  type LinkedGroupCascadeContext,
  type LinkedGroupCascadeResult,
  type LinkedGroupCascadeStep,
  type LinkedGroupRemoval,
  type LinkedGroupRemovalSeed,
  type RemovalRecordContext,
} from "./linked-group-cascade.js";
import { MarkerReductionTally } from "./marker-reduction-tally.js";
import {
  clearBreakPending,
  markBreakPending,
  requireUnit,
  type BattleUnit,
} from "../model/battle-unit.js";
import { applyExerciseScaling } from "../model/exercise-scaling-policy.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { BreakDefeatSource } from "../model/break-deferral.js";
import { createHitPoint, truncateFraction } from "../model/resource-gauge.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import type { ValueChange } from "../events/state-delta.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, EffectInstanceId, MarkerInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/**
 * `BreakResolutionService`（`05_ドメインモデル.md`）が必要とする因果関係コンテキスト。
 * 除去バッチをそのまま`linked-group-cascade.ts`へ委譲するため、そちらの契約
 * （`onFactEventForPassiveChain`を含む）をそのまま引き継ぐ。
 */
export interface BreakResolutionContext extends Omit<
  LinkedGroupCascadeContext,
  "exercise" | "resolveBreak"
> {
  /** R-TEX-03 #4／R-TEX-04 #4: ブレイク回数の正本と、強化の基準になる原基準値。 */
  readonly exercise: ExerciseRuntime;
}

/** 再計算を伴う処理が要る、演習の原基準値（R-TEX-04 #4）とブレイク解決（R-TEX-03）の組。 */
export type ExerciseResolution = Pick<LinkedGroupCascadeContext, "exercise" | "resolveBreak">;

/**
 * 失効・解除・再計算の文脈`base`へ演習の状態を加える、唯一の組み立て。片方だけが伝播すると、
 * その経路でだけ割合補正の基準値が狂うか、敵が戦闘不能として観測されるため、必ず組で渡す。
 */
export function withExerciseResolution<
  T extends RemovalRecordContext & Pick<LinkedGroupCascadeContext, "onFactEventForPassiveChain">,
>(
  base: T,
  exercise: ExerciseRuntime | undefined,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): NoInfer<T> & ExerciseResolution {
  if (exercise === undefined) {
    return { ...base, exercise, resolveBreak: undefined };
  }
  return {
    ...base,
    exercise,
    // R-TEX-03 #2: `defeatSource`（各シームが渡す「その経路の`UnitDefeated`と同じ
    // 発生源」）を必ず転送する。落とすと`UnitBroken`が発生源を持たないイベントになり、
    // `sourceSelector: SELF`の撃破トリガーが`isSourceUnattributed`のグローバル扱いで
    // 撃破していない味方まで発動させてしまう（`trigger-selector-evaluator.ts`）。
    // R-TEX-03 #5: 保留か即時かの判断は`deferOrResolveBreakSteps`が1か所で行う。
    resolveBreak: (targetUnitId, units, causeEventId, defeatSource) =>
      deferOrResolveBreakSteps(
        { ...base, exercise },
        units,
        targetUnitId,
        effectActions,
        causeEventId,
        defeatSource,
      ),
  };
}

/**
 * R-MEM-04: メモリー由来の付与は具体的な付与者ユニットを持たず`sourceSide`だけを持つ。
 * R-TEX-05 #2の解除免除はこの形だけを対象にする（「敵陣営が付与したもの」ではなく
 * 「メモリーが付与したもの」が免除対象であるため、`sourceUnitId`の不在が判定条件になる）。
 */
function isMemoryGranted(grant: {
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: unknown;
}): boolean {
  return grant.sourceUnitId === undefined && grant.sourceSide !== undefined;
}

/**
 * R-TEX-05 #2の解除対象から外れる保持分。メモリー由来（R-MEM-04）と、解除不可
 * （`dispellable: false`）を宣言した効果・マーカーがこれにあたる。後者は
 * `REMOVE_EFFECTS`（R-EFF-02）と同じ扱いで、演習のブレイクでも解除しない。
 * 発生源・符号は問わない — `dispellable`は解除可否だけを表すフラグであり、
 * 味方が敵へ付与した解除不可デバフも同じく残る。
 */
function isExemptFromBreakRemoval(grant: {
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: unknown;
  readonly duration: { readonly definition: { readonly dispellable: boolean } };
}): boolean {
  return isMemoryGranted(grant) || grant.duration.definition.dispellable === false;
}

/**
 * R-TEX-05 #2／R-TEX-07: ブレイクしたユニット**自身**が保持する、メモリー由来でも
 * 解除不可でもない効果・マーカーを解除対象にする。
 *
 * R-EFF-09の整合だけは`dispellable`より優先する — 解除対象になった親と同じ
 * `linkedEffectGroupId`を持つメンバーは、解除不可でも道連れにする（「カスケードは
 * `dispellable`を問わない」）。ただしカスケードそのものを走らせると他ユニットが
 * 保持するメンバーまで巻き込むが、敵が味方へ付与済みの効果・マーカーはブレイクで
 * 解除しない（R-TEX-07 #1）。`planGroupRemovals`へ渡す盤面をブレイク対象
 * 1体に閉じることで、到達範囲を同一ユニット内へ限定する。
 *
 * 道連れになったメンバーは自身の資格では解除されないため、直接解除（`REMOVED`／
 * `cascaded: false`）と区別して`LINKED_GROUP_CASCADE`／`cascaded: true`で発行する
 * （R-EFF-09。`EffectRemoved`／`MarkerRemoved`の契約もこの区別を要求する）。
 */
function breakRemovals(target: BattleUnit): readonly LinkedGroupRemoval[] {
  const holderUnitId = target.battleUnitId;
  const seeds: LinkedGroupRemovalSeed[] = [];
  // メモリー由来の免除だけは連動でも取り消さない。R-TEX-05 #2はこれを
  // 「解除しない」と無条件に定めており、解除不可の免除より強い。
  const memoryGranted = new Set<EffectInstanceId | MarkerInstanceId>();
  for (const effect of target.appliedEffects) {
    const { effectInstanceId } = effect;
    if (isMemoryGranted(effect)) {
      memoryGranted.add(effectInstanceId);
    }
    if (!isExemptFromBreakRemoval(effect)) {
      seeds.push({
        member: { kind: "EFFECT", effectInstanceId },
        holderUnitId,
        reason: "REMOVED",
      });
    }
  }
  for (const marker of target.markers.grants) {
    const { markerInstanceId } = marker;
    if (isMemoryGranted(marker)) {
      memoryGranted.add(markerInstanceId);
    }
    if (!isExemptFromBreakRemoval(marker)) {
      seeds.push({
        member: { kind: "MARKER", markerInstanceId },
        holderUnitId,
        reason: "REMOVED",
      });
    }
  }
  return planGroupRemovals([target], seeds).filter(
    ({ member }) =>
      !memoryGranted.has(
        member.kind === "EFFECT" ? member.effectInstanceId : member.markerInstanceId,
      ),
  );
}

/** 実際に値が変わった基礎ステータスだけの差分（`UnitRevived`が所有する）。 */
function baseCombatStatsDelta(
  before: CombatStats,
  after: CombatStats,
): Readonly<Partial<Record<keyof CombatStats, ValueChange<number>>>> {
  const delta: Partial<Record<keyof CombatStats, ValueChange<number>>> = {};
  for (const field of Object.keys(after) as (keyof CombatStats)[]) {
    if (before[field] !== after[field]) {
      delta[field] = { before: before[field], after: after[field] };
    }
  }
  return delta;
}

/**
 * R-CEX-07 #5: 複合戦術演習の`UnitBroken`だけが持つ、ブレイクさせた編成の番号と超過ダメージ。
 * 編成に属するボスは複合戦術演習にしかいない。編成は番号順に出撃し、終了した編成も盤面の一覧に
 * 残るため、出撃中の編成は味方の最大の編成番号になる。
 */
function combinedExerciseBreakFields(
  units: readonly BattleUnit[],
  bossUnitId: BattleUnitId,
  overkillDamage: number,
): { readonly formationNumber?: number; readonly overkillDamage?: number } {
  if (requireUnit(units, bossUnitId).formationNumber === undefined) {
    return {};
  }
  const allyFormations = units
    .filter((unit) => unit.side === "ALLY")
    .map((unit) => unit.formationNumber ?? 1);
  return { formationNumber: Math.max(...allyFormations), overkillDamage };
}

/**
 * R-TEX-03／05／06: 演習中の敵ユニットのHP0到達を、戦闘不能に代えてブレイクとして
 * 解決し、同一の解決ステップ内で復活まで原子的に完了する。**全ての戦闘不能判定箇所が
 * 経由する単一のシーム**であり、この経路を通らないHP0到達は演習でも`UnitDefeated`に
 * なってしまう（`break-resolution.ts`の`requireBreakResolution`がその配線漏れを
 * 実行時に検出する）。
 *
 * 手順は`06_戦闘状態遷移.md`「ブレイクと復活（戦術演習）」の順:
 *
 * 1. ブレイク回数を1増やし`UnitBroken`を発行する（R-TEX-03 #3／#4）。勝敗判定・
 *    行動順キューからの除去・スキル解決の中断は行わない — このサービスはHPと
 *    効果保持だけを触り、キュー・進行状態には一切触れないことでそれを保証する
 *    （R-TEX-06 #2／#3のAP・PP・EX・CT・チャージ・RuntimeCounter・予約の引き継ぎも同じ）。
 * 2. `UnitBroken`をPS/Memory即時連鎖へ渡し、「敵撃破時」契機を発動させる
 *    （R-TEX-03 #2。照合側は`trigger-event-matching.ts`）。
 * 3. 自身の非メモリー由来かつ解除可能な効果・マーカーを解除する（R-TEX-05 #2）。
 * 4. 原基準値からブレイク強化を再計算して`baseCombatStats`を書き換え、R-STA-04の
 *    再計算で戦闘中ステータスへ合成する（R-TEX-04 #4）。1項目ごとに、その変化の
 *    状態更新・候補検出を終えてから次の項目へ進む。
 * 5. 強化後の最大HPまで全回復し`UnitRevived`を発行する（R-TEX-05 #3／#5）。
 *
 * 候補の発動は`UnitRevived`まで待つ（R-TEX-06 #1）。効果処理の内側ではそのフェーズの保留
 * フレームが、効果処理の外では継続ダメージの`activationDeferralForBreak`か、
 * `PassiveChainResolver`がブレイク解決中に開くフレームが受け止める。
 *
 * 回復（R-HEAL系）の経路は一切使わない（R-TEX-05 #4）— 回復量補正・回復リンク転送・
 * 回復契機トリガーのいずれも発生させないため、`HealApplied`ではなく`UnitRevived`が
 * 直接HP差分を所有する。
 */
export function* resolveBreakSteps(
  context: BreakResolutionContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  causeEventId: DomainEventId,
  /**
   * R-TEX-03 #2: この経路の`UnitDefeated`が載せていたのと同じ発生源。`sourceSelector`
   * で絞る「敵撃破時」トリガーが、Catalog定義のまま`UnitBroken`でも成立するために要る。
   */
  defeatSource: BreakDefeatSource = {},
): Generator<LinkedGroupCascadeStep, LinkedGroupCascadeResult, readonly BattleUnit[] | undefined> {
  let working = units;
  // 解決中の敵は既にHP0なので、解除・強化の再計算が新たなブレイクへ到達することはない。
  const recalculationContext: LinkedGroupCascadeContext = { ...context, resolveBreak: undefined };
  const broken = context.exercise.recordBreak();

  const brokenEvent = context.recorder.record({
    eventType: "UnitBroken",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: causeEventId,
    rootEventId: context.rootEventId,
    // R-TEX-03 #2: 撃破元をそのまま引き継ぐ（ブレイク対象自身にしない）。
    ...(defeatSource.sourceUnitId !== undefined ? { sourceUnitId: defeatSource.sourceUnitId } : {}),
    ...(defeatSource.sourceSide !== undefined ? { sourceSide: defeatSource.sourceSide } : {}),
    targetUnitIds: [targetUnitId],
    payload: {
      unitId: targetUnitId,
      breakNumber: broken.breakNumber,
      turnNumber: context.turnNumber,
      totalScore: context.exercise.totalScore,
      causeEventId,
      ...(defeatSource.sourceUnitId !== undefined
        ? { sourceUnitId: defeatSource.sourceUnitId }
        : {}),
      ...(defeatSource.sourceSide !== undefined ? { sourceSide: defeatSource.sourceSide } : {}),
      ...combinedExerciseBreakFields(working, targetUnitId, broken.overkillDamage),
    },
    stateDelta: { exercise: { breakCount: { before: broken.before, after: broken.after } } },
  });
  let lastEventId = brokenEvent.eventId;

  // R-TEX-03 #2: 撃破トリガーの発動を、解除・強化・全回復より前に完了させる
  // （`06_戦闘状態遷移.md`の手順2）。連鎖が状態を変えたなら以降はその最新stateで進む。
  const injectedAfterBreak = yield { events: [brokenEvent], units: working };
  if (injectedAfterBreak !== undefined) {
    working = injectedAfterBreak;
  }

  const reductions = new MarkerReductionTally(context, "BREAK");
  const removed = yield* removeGroupMembersSteps(
    recalculationContext,
    working,
    breakRemovals(requireUnit(working, targetUnitId)),
    effectActions,
    lastEventId,
    "EffectRemoved",
    { onMarkerReduced: reductions.add },
  );
  working = yield* reductions.settleSteps(removed.units);
  lastEventId = removed.lastEventId;

  // R-TEX-04 #4: 強化は毎回**原基準値**から再計算する（複利にしない）。
  const beforeScaling = requireUnit(working, targetUnitId);
  const enhancedBase = applyExerciseScaling(
    context.exercise.originalBossBaseCombatStats,
    broken.breakNumber,
  );

  // R-STA-04: 基礎側が動くので、残存効果（メモリー由来など）の割合・固定値補正を強化後の
  // 基礎値へ合成し直す。差分は既存の`CombatStatChanged`が所有する。
  //
  // 1項目ずつ強化し、その変化が起こすカウンター更新・失効と候補検出
  // （R-TEX-06 #6）を終えてから次へ進む。発動は復活まで保留されるため間に挟まらない。
  for (const field of COMBAT_STAT_FIELDS) {
    working = working.map((unit) =>
      unit.battleUnitId === targetUnitId
        ? { ...unit, baseCombatStats: { ...unit.baseCombatStats, [field]: enhancedBase[field] } }
        : unit,
    );
    const recalculation = yield* recalculateSingleCombatStatSteps(
      recalculationContext,
      working,
      targetUnitId,
      field,
      effectActions,
      lastEventId,
      "BREAK_ENHANCEMENT",
    );
    working = recalculation.units;
    lastEventId = recalculation.lastEventId;
  }

  // R-TEX-05 #3: 強化後の最大HPまで全回復する。R-NUM-02に従い、全精度で保持される
  // `combatStats.maximumHp`をHPゲージ境界で整数化する（他のHP適用経路と同じ規約）。
  const beforeRevival = requireUnit(working, targetUnitId);
  const hpBefore = beforeRevival.currentHp;
  const enhancedMaximumHp = truncateFraction(beforeRevival.combatStats.maximumHp);
  // R-TEX-06 #4.3: 保留の印はHPを戻すのと同じ更新で外す。解除・強化の途中で先に外すと、
  // その間だけHP0の敵が戦闘不能として観測されうる窓が開いてしまう。
  const revived: BattleUnit = {
    ...clearBreakPending(beforeRevival),
    currentHp: createHitPoint(enhancedMaximumHp, enhancedMaximumHp),
  };
  working = working.map((unit) => (unit.battleUnitId === targetUnitId ? revived : unit));

  const revivedEvent = context.recorder.record({
    eventType: "UnitRevived",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: lastEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: targetUnitId,
    targetUnitIds: [targetUnitId],
    payload: {
      unitId: targetUnitId,
      breakNumber: broken.breakNumber,
      hpAfter: revived.currentHp,
      baseCombatStats: enhancedBase,
    },
    stateDelta: {
      units: {
        [targetUnitId]: {
          hp: { before: hpBefore, after: revived.currentHp },
          baseCombatStats: baseCombatStatsDelta(beforeScaling.baseCombatStats, enhancedBase),
        },
      },
    },
  });
  lastEventId = revivedEvent.eventId;

  const injectedAfterRevival = yield { events: [revivedEvent], units: working };
  if (injectedAfterRevival !== undefined) {
    working = injectedAfterRevival;
  }

  return { units: working, lastEventId };
}

/**
 * R-TEX-03 #5: HP0到達を**保留するか即時解決するか**を決める、全到達検出経路の共通の
 * 入口。判断材料は「効果処理フェーズの内側か」（＝保留フレームが積まれているか）だけで
 * あり、到達経路（通常ヒット・追撃・反射・リンク・サブユニット追加ヒット・
 * `MODIFY_RESOURCE`・最大HP減少クランプ）には依存しない。
 *
 * - 効果処理フェーズの内側: 保留を記録し、対象へ保留の印を立てて何も発行せずに返る。
 *   `lastEventId`は`causeEventId`のまま — このヒットは因果の連なりを進めない。
 *   解決は当該フェーズの末尾（R-TEX-06 #5）で駆動側が行う。
 * - フェーズの外（行動開始時の継続ダメージ・ターン境界の期間満了・行動外トップレベル
 *   イベント・上限低下によるHPの切り下げ）: 保留先が存在しないため到達時点で解決する。
 *
 * 呼び出し側は`resolveBreakSteps`とまったく同じ形（`BreakResolutionSteps`）で受け取る
 * ため、保留か即時かで駆動コードを分岐させる必要がない。
 *
 * 印を立てる処理は`markBreakPendingIfDeferred`と重複するが、どちらも必要である。
 * 到達したイベントを発行する前に観測窓を閉じるのはシーム側の責務（R-TEX-06 #4.3、
 * `markBreakPendingIfDeferred`のコメント参照）であり、ここでの再適用は、その先回りを
 * しないシームでも印が必ず立つことを保証する最後の砦になる（冪等）。
 */
export function* deferOrResolveBreakSteps(
  context: BreakResolutionContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  causeEventId: DomainEventId,
  defeatSource: BreakDefeatSource = {},
): Generator<LinkedGroupCascadeStep, LinkedGroupCascadeResult, readonly BattleUnit[] | undefined> {
  if (!context.exercise.deferredBreaks.isDeferring) {
    return yield* resolveBreakSteps(
      context,
      units,
      targetUnitId,
      effectActions,
      causeEventId,
      defeatSource,
    );
  }
  context.exercise.deferredBreaks.defer({ targetUnitId, causeEventId, defeatSource });
  return {
    units: units.map((unit) =>
      unit.battleUnitId === targetUnitId ? markBreakPending(unit) : unit,
    ),
    lastEventId: causeEventId,
  };
}

/**
 * `resolveBreakSteps`を`context.onFactEventForPassiveChain`（あれば）で同期的に駆動する
 * 薄いwrapper。generatorを自分で駆動しない呼び出し側（`resource-modification-service.ts`など）が
 * 使う。
 */
export function resolveBreak(
  context: BreakResolutionContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  causeEventId: DomainEventId,
  defeatSource: BreakDefeatSource = {},
): LinkedGroupCascadeResult {
  const steps = resolveBreakSteps(
    context,
    units,
    targetUnitId,
    effectActions,
    causeEventId,
    defeatSource,
  );
  let step = steps.next();
  while (!step.done) {
    let currentUnits = step.value.units;
    if (context.onFactEventForPassiveChain !== undefined) {
      for (const event of step.value.events) {
        currentUnits = context.onFactEventForPassiveChain(event, currentUnits);
      }
    }
    step = steps.next(currentUnits);
  }
  return step.value;
}
