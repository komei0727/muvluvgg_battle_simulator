import { requireUnit } from "./action-resolution-shared.js";
import { resetRuntimeCounter } from "../model/runtime-counter-state.js";
import { collectResolutionScopeResets } from "../triggering/runtime-counter-matcher.js";
import type { ActiveEffectSequenceResolution } from "../triggering/effect-sequence-runtime-counter-matcher.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { ResolutionResult } from "./resolution-result.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { SkillDefinitionId, UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { RuntimeCounterUpdateDefinition } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
/**
 * `beginEffectSequenceResolution`/`finalizeEffectSequenceResolution`/
 * `finalizeResolutionScope`が発行するイベントに共通する因果関係コンテキスト。
 * `PassiveActivationRuntime`が1解決スコープぶん保持するenvelope値をそのまま渡す。
 */
export interface ResolutionScopeLifecycleContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
}

/**
 * EFF-006: 呼び出し側（`action-skill-use-resolver.ts`のAS/EX、
 * `action-charge-resolver.ts`のチャージ解放、この行動専用`activatePassiveCandidate`
 * のPS自身のEffectSequence）が、これから解決する1つのEffectSequenceが宣言する
 * `counterUpdates`（あれば）を登録する。`skillUseId`はその解決を一意に識別する
 * 既存の実行時識別子であり、`EFFECT_SEQUENCE`スコープのcounterの保持先キーにも
 * そのまま使う。`counterUpdates`が空配列でも登録して構わない（マッチ対象が
 * 無いだけで、`finalizeEffectSequenceResolution`の呼び出しは省略できない —
 * 呼び出し側は毎回対で呼ぶ契約にした方が単純なため）。
 */
export function beginEffectSequenceResolution(
  activeEffectSequenceResolutions: Map<SkillUseId, ActiveEffectSequenceResolution>,
  skillUseId: SkillUseId,
  actorUnitId: BattleUnitId,
  skillDefinitionId: SkillDefinitionId,
  counterUpdates: readonly RuntimeCounterUpdateDefinition[],
): void {
  activeEffectSequenceResolutions.set(skillUseId, {
    actorUnitId,
    skillDefinitionId,
    counterUpdates,
  });
}

/**
 * EFF-006: `EffectSequence`は状態を持たないため、1回の解決が完了した時点で（中断でも）必ず
 * そのcounterを破棄する（`SkillRuntime`の`resetScope: "RESOLUTION_SCOPE"`と異なり、宣言による
 * 選択の余地がない）。
 *
 * `RuntimeCounterReset`は観測専用で、候補検出も他のcounterの更新も起こさない（決定A6-4）。
 * 戻り値の`lastEventId`は最後に記録した破棄イベント。破棄するものが無ければ`cursor`のまま。
 */
export function finalizeEffectSequenceResolution(
  context: ResolutionScopeLifecycleContext,
  activeEffectSequenceResolutions: Map<SkillUseId, ActiveEffectSequenceResolution>,
  units: readonly BattleUnit[],
  skillUseId: SkillUseId,
  cursor: DomainEventId,
): ResolutionResult {
  const resolution = activeEffectSequenceResolutions.get(skillUseId);
  activeEffectSequenceResolutions.delete(skillUseId);
  if (resolution === undefined) {
    return { units, lastEventId: cursor };
  }
  let currentUnits = units;
  let lastEventId = cursor;
  const actor = requireUnit(currentUnits, resolution.actorUnitId);
  const counters = actor.effectSequenceCounters?.[skillUseId] ?? {};
  for (const counterId of Object.keys(counters) as (keyof typeof counters)[]) {
    const currentActor = requireUnit(currentUnits, resolution.actorUnitId);
    const currentCounters = currentActor.effectSequenceCounters?.[skillUseId] ?? {};
    const result = resetRuntimeCounter(currentCounters, counterId);
    if (result === undefined) {
      continue;
    }
    const carryBefore = currentCounters[counterId]?.carry ?? 0;
    // `effectSequenceCounters`は`skillCounters`と異なり、この
    // 解決が完了したら`skillUseId`エントリ自体も完全に消す（空の`{}`を
    // 残す既存の非対称な規約を流用しない — `captureBattleState`/
    // `applyTwoLevelCounterDeltas`（`pruneEmptyFirstLevelEntries`）が実状態と
    // 一致させるためにも、最後のcounterを消した時点でキー自体を削除する）。
    const nextEffectSequenceCounters = { ...currentActor.effectSequenceCounters };
    if (Object.keys(result.counters).length === 0) {
      delete nextEffectSequenceCounters[skillUseId];
    } else {
      nextEffectSequenceCounters[skillUseId] = result.counters;
    }
    const hasRemainingEntries = Object.keys(nextEffectSequenceCounters).length > 0;
    const { effectSequenceCounters: _omit, ...actorWithoutCounters } = currentActor;
    const updatedActor: BattleUnit = hasRemainingEntries
      ? { ...actorWithoutCounters, effectSequenceCounters: nextEffectSequenceCounters }
      : actorWithoutCounters;
    currentUnits = currentUnits.map((u) =>
      u.battleUnitId === updatedActor.battleUnitId ? updatedActor : u,
    );
    const recorded = context.recorder.record({
      eventType: "RuntimeCounterReset",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      skillUseId,
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: context.rootEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: resolution.actorUnitId,
      payload: {
        ownerUnitId: resolution.actorUnitId,
        scope: "EFFECT_SEQUENCE",
        counter: counterId,
        skillDefinitionId: resolution.skillDefinitionId,
        before: result.change.before,
      },
      stateDelta: {
        units: {
          [resolution.actorUnitId]: {
            effectSequenceCounters: {
              [skillUseId]: { [counterId]: { before: result.change.before, after: undefined } },
            },
            ...(carryBefore !== 0
              ? {
                  effectSequenceCounterCarry: {
                    [skillUseId]: { [counterId]: { before: carryBefore, after: undefined } },
                  },
                }
              : {}),
          },
        },
      },
    });
    lastEventId = recorded.eventId;
  }
  return { units: currentUnits, lastEventId };
}

/**
 * `R-EFF-11`「解決スコープ終了時にリセットするcounter」。呼び出し側が、担当する1解決スコープの
 * 候補解決をすべて終えた後に必ず1回呼び出す。`resetScope: "RESOLUTION_SCOPE"`を宣言し現在値を
 * 持つcounterを破棄して`RuntimeCounterReset`を記録する。
 *
 * `RuntimeCounterReset`は観測専用で、候補検出・再生成・他のcounterの更新を起こさない
 * （決定A6-4）ため、破棄は1回で終わる。戻り値の`lastEventId`は最後に記録した破棄イベント。
 * 破棄するものが無ければ受け取った`cursor`のままとし、呼び出し側の因果カーソルを無関係な
 * イベントで上書きしない。
 */
export function finalizeResolutionScope(
  context: ResolutionScopeLifecycleContext,
  unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  skillDefinitions: ReadonlyMap<SkillDefinitionId, SkillDefinition>,
  units: readonly BattleUnit[],
  cursor: DomainEventId,
): ResolutionResult {
  let currentUnits = units;
  let lastEventId: DomainEventId = cursor;
  for (const target of collectResolutionScopeResets({
    units: currentUnits,
    unitDefinitions,
    skillDefinitions,
  })) {
    const owner = requireUnit(currentUnits, target.ownerUnitId);
    const counters = owner.skillCounters?.[target.skillDefinitionId] ?? {};
    // 破棄されるcarryもstateDeltaへ含めるため、
    // `resetRuntimeCounter`が削除する前に読み取っておく。
    const carryBefore = counters[target.counter]?.carry ?? 0;
    const result = resetRuntimeCounter(counters, target.counter);
    if (result === undefined) {
      continue;
    }
    const updatedOwner: BattleUnit = {
      ...owner,
      skillCounters: { ...owner.skillCounters, [target.skillDefinitionId]: result.counters },
    };
    currentUnits = currentUnits.map((u) =>
      u.battleUnitId === owner.battleUnitId ? updatedOwner : u,
    );
    const recorded = context.recorder.record({
      eventType: "RuntimeCounterReset",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: context.rootEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: target.ownerUnitId,
      payload: {
        ownerUnitId: target.ownerUnitId,
        scope: "SKILL_RUNTIME",
        counter: target.counter,
        skillDefinitionId: target.skillDefinitionId,
        before: result.change.before,
      },
      stateDelta: {
        units: {
          [target.ownerUnitId]: {
            skillCounters: {
              [target.skillDefinitionId]: {
                // `after: 0`ではなく`undefined`にして、
                // 独立Reducerがキー自体を削除できるようにする（実状態の
                // `resetRuntimeCounter`と同じく、値0で残すのではなく削除）。
                [target.counter]: { before: result.change.before, after: undefined },
              },
            },
            // carryが実際に非0だった場合だけ
            // `skillCounterCarry`を持つ（0のcarryは元々`captureBattleState`
            // が省略するキーのため、削除する意味のある差分がない）。
            ...(carryBefore !== 0
              ? {
                  skillCounterCarry: {
                    [target.skillDefinitionId]: {
                      [target.counter]: { before: carryBefore, after: undefined },
                    },
                  },
                }
              : {}),
          },
        },
      },
    });
    lastEventId = recorded.eventId;
  }
  return { units: currentUnits, lastEventId };
}
