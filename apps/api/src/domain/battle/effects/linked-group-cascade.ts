import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { recalculateCombatStatsSteps } from "./combat-stat-recalculation-service.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { changeMarkers, markerTotalChange } from "../model/marker-holdings.js";
import { toEffectSnapshot, toMarkerSnapshot } from "../events/state-delta.js";
import {
  collectLinkedGroupMembers,
  type HeldGroupMember,
  type LocatedGroupMember,
} from "../model/linked-effect-group.js";
import type { MarkerReduction } from "./marker-reduction-tally.js";
import type { LinkedEffectGroupRole } from "../../catalog/definitions/duration-definition.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type {
  EffectExpirationReason,
  EffectRemovalReason,
  MarkerRemovalReason,
} from "../events/domain-event.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { ResolveBreakHook } from "./../events/break-resolution.js";
import type {
  ActionId,
  DomainEventId,
  EffectInstanceId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";

/**
 * `duration-expiry-service.ts`の`ExpireEffectsContext`・
 * `marker-removal-service.ts`の`RemoveMarkersContext`・
 * `effect-removal-service.ts`の`RemoveEffectsContext`・
 * `freeze-removal-service.ts`の`RemoveFreezeStepsContext`が共通に持つ形。
 * この4経路すべてがR-EFF-09のカスケードを同じ実装で行うため、依存方向を
 * 一方向（各サービス→本モジュール）に保つためここで独立に宣言する
 * （madgeの循環依存検査は型のみのimportも辺として数えるため）。
 */
export interface LinkedGroupCascadeContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /**
   * 1メンバーの除去（イベント記録＋CombatStat再計算）ごとに、
   * 次のメンバーへ進む前にPS/Memoryの即時連鎖へ通知する
   * （`08_ドメインイベント.md`「各イベントに対応するPS/Memory候補を直ちに解決する」）。
   * まとめて最後に通知すると、子の`EffectExpired`をtriggerにするPSが、イベント順では
   * まだ存在する親Marker／親効果を既に除去済みとして観測してしまう。
   * `freeze-removal-service.ts`の`RemoveFreezeContext`と同じ形・同じ役割で、
   * 未指定なら通知しない（呼び出し側がgenerator経由で自分で駆動する経路）。
   */
  readonly onFactEventForPassiveChain?: (
    event: ChainNotification,
    units: readonly BattleUnit[],
  ) => readonly BattleUnit[];
  /**
   * R-TEX-04 #4: 除去に伴うCombatStat再計算が割合補正の基準にする原基準値と、
   * R-TEX-03 #5: その再計算がHP上限を下げて現在HPが0へ切り下げられた場合のブレイク解決。
   * 省略を許すと、渡し忘れた経路だけ割合補正が強化後の基礎値を基準にしてしまうため、
   * 演習でない戦闘でも`undefined`を明示させる。`withExerciseResolution`が両方を組み立てる。
   */
  readonly exercise: ExerciseRuntime | undefined;
  readonly resolveBreak: ResolveBreakHook | undefined;
}

/** 除去を伴わない記録（期間・消費・スタックの減算）だけを行う処理が必要とする因果関係。 */
export type RemovalRecordContext = Omit<
  LinkedGroupCascadeContext,
  "onFactEventForPassiveChain" | "exercise" | "resolveBreak"
>;

/**
 * `eventsStart`以降に記録されたイベントを順に`onFactEventForPassiveChain`へ渡し、
 * PS/Memory連鎖が書き換えた`units`を返す（callback未指定なら`units`をそのまま返す）。
 * カスケード分（`removeCascadedMembers`）とseed分（各サービスの除去ループ）が
 * 同じ粒度・同じ手順で通知するための共有ヘルパー。
 *
 * callbackを持たない経路（PS自身のEffectSequence解決が`passive-activation-service.ts`
 * から委譲される経路）は、`freeze-removal-service.ts`の`removeFreezeEffectSteps`と
 * 同じく`expireEffectsSteps`が`yield`するステップをdriverへ渡す設計であり、
 * そちらの粒度はdriver側が決める（ダメージpipelineの消費失効フックも同じ
 * ステップ型を使う）。
 */
export function notifyRemovalStep(
  context: LinkedGroupCascadeContext,
  units: readonly BattleUnit[],
  eventsStart: number,
): readonly BattleUnit[] {
  if (context.onFactEventForPassiveChain === undefined) {
    return units;
  }
  let working = units;
  for (const event of context.recorder.getNotifications().slice(eventsStart)) {
    working = context.onFactEventForPassiveChain(event, working);
  }
  return working;
}

/**
 * `AppliedEffect`のカスケード失効を表すイベント種別。自然失効の起点（時間制限・
 * 消費・特殊失効・凍結解除）に連なるカスケードは`EffectExpired`、`REMOVE_EFFECTS`
 * による能動的な解除に連なるカスケードは`EffectRemoved`で表す
 * （`domain-event.ts`の`EffectRemovalReason`コメント）。
 */
export type CascadedEffectEventType = "EffectExpired" | "EffectRemoved";

export interface LinkedGroupCascadeStep {
  readonly events: readonly ChainNotification[];
  /** このステップ完了直後（`yield`時点）の`units` — `.next()`へ渡す基点として使う。 */
  readonly units: readonly BattleUnit[];
}

export interface LinkedGroupCascadeResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

function isEffectiveNow(unit: BattleUnit, effectInstanceId: EffectInstanceId): boolean {
  return selectEffectiveInstances(
    unit.appliedEffects.map((effect) => ({
      effectInstanceId: effect.effectInstanceId,
      kindKey: effect.kindKey,
      duplicate: effect.duplicate,
      magnitude: effect.magnitude,
    })),
  ).has(effectInstanceId);
}

/**
 * `linkedEffectGroupRole`から失効順の優先度を導く。R-EFF-09「同時失効では、子効果を
 * 先に失効させ、最後に親効果を失効させる」を、ロールを持たない（レガシー、対称
 * カスケード）メンバーを挟んだ3段で表す。
 */
function cascadeOrderTier(role: LinkedEffectGroupRole | undefined): number {
  if (role === "CHILD") {
    return 0;
  }
  return role === "PARENT" ? 2 : 1;
}

/**
 * 除去バッチの1メンバーと、そのメンバー固有の失効・解除理由。
 *
 * カスケード分とseed分を別々のリストとして順に処理すると、除去バッチ**全体**では
 * R-EFF-09の「子を先に、親を最後に」が崩れる
 * （同一グループに複数`PARENT`がある合法な定義で、非seedの`PARENT`がカスケード分
 * として先に失効し、その後でseedの`CHILD`が失効し得た）。両者を単一のリストへ
 * まとめ、メンバーごとの`reason`/`cascaded`を保持したまま一度だけrole順へ整列する。
 */
export interface LinkedGroupRemoval extends HeldGroupMember {
  /**
   * `EffectExpirationReason`／`EffectRemovalReason`／`MarkerRemovalReason`のいずれか。
   * 3つのunionの和は`MarkerRemovalReason`（`REMOVED`＋失効4種）に一致する。
   * `AppliedEffect`側は`effectEventType`と組み合わせて`asEffectExpirationReason`／
   * `asEffectRemovalReason`で狭める。
   */
  readonly reason: MarkerRemovalReason;
  readonly cascaded: boolean;
}

/** 除去が確定した1件。連動で巻き込む分は含めない。 */
export interface LinkedGroupRemovalSeed extends HeldGroupMember {
  readonly reason: MarkerRemovalReason;
}

/**
 * `EffectExpired`が運べる理由の閉じたリスト。`MarkerRemovalReason`のうち、
 * `REMOVED`は`EffectRemoved`固有の理由であり（`domain-event.ts`の
 * `EffectRemovalReason`）、`MarkerState`専用の解除契機のため含まない。
 * `SOURCE_DEFEATED`は当初`MarkerState`専用（M7-020、Issue #279）だったが、
 * `APPLY_SHIELD`（Issue #660）へ拡張したため`EffectExpirationReason`にも含む。
 */
const EFFECT_EXPIRATION_REASONS: readonly EffectExpirationReason[] = [
  "TIME_LIMIT",
  "CONSUMPTION",
  "EXPIRATION_CONDITION",
  "SHIELD_DEPLETED",
  "SUBUNIT_DEPLETED",
  "SOURCE_DEFEATED",
  "LINKED_GROUP_CASCADE",
];

/**
 * `EffectExpired`が運べる理由へ狭める。`effectEventType`が`EffectExpired`の
 * 呼び出し（期間満了・消費・特殊失効・凍結解除・付与者戦闘不能）が上記以外を
 * 渡すことはないため、到達したら呼び出し側の配線ミスとして明確に失敗させる。
 * 除外リストではなく許可リストで判定するのは、`MarkerRemovalReason`へMarker固有の
 * 理由が増えても自動的に拒否側へ落ちるようにするため。
 */
function asEffectExpirationReason(reason: MarkerRemovalReason): EffectExpirationReason {
  const allowed = EFFECT_EXPIRATION_REASONS.find((candidate) => candidate === reason);
  if (allowed === undefined) {
    throw new Error(
      `EffectExpired cannot carry reason "${reason}" — only MarkerState carries REMOVED (active removal, EffectRemoved固有); see domain-event.ts`,
    );
  }
  return allowed;
}

/** `EffectRemoved`が運べる理由へ狭める（`asEffectExpirationReason`と対）。 */
function asEffectRemovalReason(reason: MarkerRemovalReason): EffectRemovalReason {
  if (reason !== "REMOVED" && reason !== "LINKED_GROUP_CASCADE") {
    throw new Error(
      `EffectRemoved cannot carry reason "${reason}" — natural expiration reasons belong to EffectExpired (domain-event.ts)`,
    );
  }
  return reason;
}

/**
 * R-EFF-09「同時失効では、子効果を先に失効させ、最後に親効果を失効させる」: `seeds`と、
 * その連動で巻き込まれるメンバーを集め、単一の除去順へ並べる。
 *
 * 第1キーは`linkedEffectGroupRole`（`CHILD`→ロールなし→`PARENT`）。
 * スキーマは同一グループの複数`PARENT`を禁じていないため、ロールを
 * 第1キーにすることでグループあたりのPARENT数をCatalog整合性検証で縛らずに
 * R-EFF-09の順序契約を満たす。第2キーは連動分か`seeds`か（連動分が先 — ロールを
 * 持たないグループではこれが唯一の親子情報で、直接失効が確定した`seeds`を「親」、
 * 引き込まれた側を「子」として扱う）。第3キーは種別（`AppliedEffect`→`MarkerState`）、
 * 第4キーは`units`の保持順（付与順）。第3・第4キーはR-EFF-09の規定に触れないが、
 * イベント列を決定的にするため固定する。
 */
export function planGroupRemovals(
  units: readonly BattleUnit[],
  seeds: readonly LinkedGroupRemovalSeed[],
): readonly LinkedGroupRemoval[] {
  const collected = collectLinkedGroupMembers(units, seeds);
  const planned: { readonly at: LocatedGroupMember; readonly removal: LinkedGroupRemoval }[] = [
    ...collected.cascaded.map((at) => ({
      at,
      removal: {
        member: at.member,
        holderUnitId: at.holderUnitId,
        reason: "LINKED_GROUP_CASCADE" as const,
        cascaded: true,
      },
    })),
    ...collected.seeds.map((at) => ({
      at,
      removal: {
        member: at.member,
        holderUnitId: at.holderUnitId,
        reason: at.seed.reason,
        cascaded: false,
      },
    })),
  ];
  return planned
    .sort(
      ({ at: a, removal: left }, { at: b, removal: right }) =>
        cascadeOrderTier(a.role) - cascadeOrderTier(b.role) ||
        Number(right.cascaded) - Number(left.cascaded) ||
        Number(a.member.kind === "MARKER") - Number(b.member.kind === "MARKER") ||
        a.unitIndex - b.unitIndex ||
        a.listIndex - b.listIndex,
    )
    .map(({ removal }) => removal);
}

/** 除去を起こした処理ごとの違い。 */
export interface GroupRemovalOptions {
  /**
   * 各除去イベントの親。`CHAINED`は直前の記録（除去・再計算）へつなぎ、`OPERATION`は常に
   * `parentEventId`を親にする。後者は`REMOVE_EFFECTS`・`REMOVE_MARKER`が使い、途中で反応した
   * 別PSの除去と、この操作自身の除去をログから見分けられるようにする。
   */
  readonly parenting?: "CHAINED" | "OPERATION";
  /** スタック数が実際に減った`MarkerRemoved`を記録するたびに呼ぶ。 */
  readonly onMarkerReduced?: ((reduction: MarkerReduction) => void) | undefined;
}

/**
 * `planGroupRemovals`が並べた対象を順に除去し、種別ごとのイベント（`AppliedEffect`は
 * `effectEventType`、`MarkerState`は`MarkerRemoved`）を発行する。`AppliedEffect`の
 * 除去直後は`recalculateCombatStats`（R-EFF-05の次点繰上げ・R-STA-04の再計算）を呼ぶ。
 * `MarkerState`はCombatStatへ直接寄与しないため呼ばない。
 *
 * 対象は計画時のインスタンスIDで固定する。各除去の直前に保持ユニットの最新の一覧だけを
 * 確認し、先行するPSの反応で既に無い対象は、別の付与分へ振り替えずに飛ばす。
 *
 * 1件を記録するたびに`yield`する。呼び出し側が`.next(updatedUnits)`でPS/Memory連鎖の結果を
 * 渡せば、次の除去はその状態を前提に進む。`yield`を必要としない呼び出し側は
 * `removeGroupMembers`を使う。
 */
export function* removeGroupMembersSteps(
  context: LinkedGroupCascadeContext,
  units: readonly BattleUnit[],
  removals: readonly LinkedGroupRemoval[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  effectEventType: CascadedEffectEventType,
  options: GroupRemovalOptions = {},
): Generator<LinkedGroupCascadeStep, LinkedGroupCascadeResult, readonly BattleUnit[] | undefined> {
  let working = units;
  let lastEventId = parentEventId;

  for (const { member, holderUnitId, reason, cascaded } of removals) {
    let notifiedCount = context.recorder.getNotifications().length;
    const removalParentEventId = options.parenting === "OPERATION" ? parentEventId : lastEventId;
    const target = working.find((unit) => unit.battleUnitId === holderUnitId);
    if (target === undefined) {
      continue;
    }

    if (member.kind === "MARKER") {
      const targetMarker = target.markers.grants.find(
        (marker) => marker.markerInstanceId === member.markerInstanceId,
      );
      if (targetMarker === undefined) {
        continue;
      }
      const markers = changeMarkers(target.markers, { removed: [member.markerInstanceId] });
      const total = markerTotalChange(target.markers, markers, targetMarker.markerId);
      working = working.map((unit) =>
        unit.battleUnitId === holderUnitId ? { ...unit, markers } : unit,
      );
      const removed = context.recorder.record({
        eventType: "MarkerRemoved",
        category: "FACT",
        turnNumber: context.turnNumber,
        cycleNumber: context.cycleNumber,
        ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
        ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
        resolutionScopeId: context.resolutionScopeId,
        parentEventId: removalParentEventId,
        rootEventId: context.rootEventId,
        sourceUnitId: target.battleUnitId,
        targetUnitIds: [target.battleUnitId],
        payload: {
          markerInstanceId: member.markerInstanceId,
          markerId: targetMarker.markerId,
          targetUnitId: target.battleUnitId,
          reason,
          ...total,
          linkedEffectGroupId: targetMarker.duration.definition.linkedEffectGroupId,
          cascaded,
        },
        stateDelta: {
          units: {
            [target.battleUnitId]: {
              markers: {
                [member.markerInstanceId]: {
                  before: toMarkerSnapshot(targetMarker),
                  after: undefined,
                },
              },
            },
          },
        },
      });
      lastEventId = removed.eventId;
      if (targetMarker.stackCount > 0) {
        options.onMarkerReduced?.({
          battleUnitId: holderUnitId,
          markerId: targetMarker.markerId,
          removedStackCount: targetMarker.stackCount,
          event: removed,
        });
      }
    } else {
      const targetEffect = target.appliedEffects.find(
        (effect) => effect.effectInstanceId === member.effectInstanceId,
      );
      if (targetEffect === undefined) {
        continue;
      }
      const wasEffective = isEffectiveNow(target, member.effectInstanceId);
      const beforeRemovalUnits = working;
      working = working.map((unit) =>
        unit.battleUnitId === target.battleUnitId
          ? {
              ...unit,
              appliedEffects: unit.appliedEffects.filter(
                (effect) => effect.effectInstanceId !== member.effectInstanceId,
              ),
            }
          : unit,
      );
      const effectPayload = {
        effectInstanceId: member.effectInstanceId,
        battleUnitId: target.battleUnitId,
        effectActionDefinitionId: targetEffect.effectActionDefinitionId,
        kindKey: targetEffect.kindKey,
        linkedEffectGroupId: targetEffect.duration.definition.linkedEffectGroupId,
        cascaded,
      };
      const effectStateDelta = {
        units: {
          [target.battleUnitId]: {
            effects: {
              [member.effectInstanceId]: {
                before: toEffectSnapshot(targetEffect, wasEffective),
                after: undefined,
              },
            },
          },
        },
      };
      const effectEnvelope = {
        category: "FACT",
        turnNumber: context.turnNumber,
        cycleNumber: context.cycleNumber,
        ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
        ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
        resolutionScopeId: context.resolutionScopeId,
        parentEventId: removalParentEventId,
        rootEventId: context.rootEventId,
        sourceUnitId: target.battleUnitId,
        targetUnitIds: [target.battleUnitId],
      } as const;
      const removed =
        effectEventType === "EffectExpired"
          ? context.recorder.record({
              eventType: "EffectExpired",
              ...effectEnvelope,
              payload: { ...effectPayload, reason: asEffectExpirationReason(reason) },
              stateDelta: effectStateDelta,
            })
          : context.recorder.record({
              eventType: "EffectRemoved",
              ...effectEnvelope,
              payload: { ...effectPayload, reason: asEffectRemovalReason(reason) },
              stateDelta: effectStateDelta,
            });
      lastEventId = removed.eventId;

      const steps = recalculateCombatStatsSteps(
        {
          recorder: context.recorder,
          turnNumber: context.turnNumber,
          cycleNumber: context.cycleNumber,
          ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
          ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
          resolutionScopeId: context.resolutionScopeId,
          rootEventId: context.rootEventId,
          exercise: context.exercise,
          resolveBreak: context.resolveBreak,
        },
        beforeRemovalUnits,
        working,
        target.battleUnitId,
        effectActions,
        lastEventId,
        effectEventType === "EffectExpired" ? "EFFECT_EXPIRED" : "EFFECT_REMOVED",
      );
      // 再計算が途中で差し出すのは最大HPの低下が起こすブレイクだけ。この除去が先に記録した
      // 未通知のイベントも一緒に渡し、記録順の通知と、1件1回の通知を保つ。
      let step = steps.next();
      while (step.done !== true) {
        const injected = yield {
          events: context.recorder.getNotifications().slice(notifiedCount),
          units: step.value.units,
        };
        notifiedCount = context.recorder.getNotifications().length;
        step = steps.next(injected ?? step.value.units);
      }
      working = step.value.units;
      lastEventId = step.value.lastEventId;
    }

    const injected = yield {
      events: context.recorder.getNotifications().slice(notifiedCount),
      units: working,
    };
    if (injected !== undefined) {
      working = injected;
    }
  }

  return { units: working, lastEventId };
}

/**
 * `removeGroupMembersSteps`を`context.onFactEventForPassiveChain`（あれば）で同期的に駆動する。
 * callbackが無い場合はステップ通知なしで最後まで進める（呼び出し側がイベント列を
 * まとめて扱う経路）。
 */
export function removeGroupMembers(
  context: LinkedGroupCascadeContext,
  units: readonly BattleUnit[],
  removals: readonly LinkedGroupRemoval[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  effectEventType: CascadedEffectEventType,
  options: GroupRemovalOptions = {},
): LinkedGroupCascadeResult {
  const steps = removeGroupMembersSteps(
    context,
    units,
    removals,
    effectActions,
    parentEventId,
    effectEventType,
    options,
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
