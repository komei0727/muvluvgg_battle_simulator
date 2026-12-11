import { requireUnit, type ActionResolutionResult } from "./action-resolution-shared.js";
import { resolveWait, type WaitCost } from "./action-wait-resolver.js";
import { resolveSkillUse } from "./action-skill-use-resolver.js";
import { resolveChargeStart, resolveChargeRelease } from "./action-charge-resolver.js";
import { resolveReservationRemovals } from "./action-reservation-removal-resolver.js";
import {
  createActionQueue,
  reorderRemainingQueue,
  type ReservedActionKind,
} from "../action/action-queue.js";
import { isExUsable, selectAsCandidate } from "../action/action-selection-policy.js";
import { evaluateActivationCondition } from "./activation-condition-evaluator.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import {
  activeStatusEffect,
  isDefeated,
  isFrozen,
  isStunned,
  type BattleUnit,
} from "../model/battle-unit.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { CompletionCheckResult } from "../outcome/completion-checkpoint.js";
import { passCompletionCheckpoint } from "./completion-checkpoint-recorder.js";
import type { TotalWarFormations } from "../model/total-war-formations.js";
import type { RandomSource } from "../../ports/random-source.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";

export interface ActionPhaseResult {
  readonly allyUnits: readonly BattleUnit[];
  readonly enemyUnits: readonly BattleUnit[];
  /**
   * `undefined` means the phase drained naturally without a result being resolved
   * （通常戦闘は勝敗、戦術演習は終了理由だけ。R-END-02／R-TEX-09）。
   */
  readonly result: CompletionCheckResult | undefined;
  /** 総力戦だけが持つ、行動フェーズ終了時点の編成状態（R-TWR-03）。 */
  readonly totalWarFormations?: TotalWarFormations;
}

function splitBySide(units: readonly BattleUnit[]): {
  ally: readonly BattleUnit[];
  enemy: readonly BattleUnit[];
} {
  return {
    ally: units.filter((unit) => unit.side === "ALLY"),
    enemy: units.filter((unit) => unit.side === "ENEMY"),
  };
}

/**
 * R-ACT-03/Q-BTL-06: WAITの消費リソースは待機の理由ではなくAP残量で決まる
 * （`06_戦闘状態遷移.md` RESOURCE_CONSUMING）。AP 1以上ならAPを1消費し、AP 0なら
 * EXゲージが満タンのときだけ全量を消費する。気絶・凍結・EX使用不可・使用可能な
 * ASなしの4経路すべてがこれに従う。
 *
 * AP・EXゲージで予約されたユニットは、手番までに先行ユニットの行動でAPを0にされ
 * EXゲージも満タンでなくなっても予約を除去されず待機する（R-ORD-01適格性の喪失は
 * チャージだけで予約された場合に限る）。このときは何も消費せず、EXゲージも
 * 増えない（`consumedResource: "AP"`・`consumedAmount: 0`として記録する）。
 */
function chooseWaitResource(actor: BattleUnit): WaitCost {
  if (actor.currentAp >= 1) {
    return "AP";
  }
  return actor.currentExtraGauge >= actor.maximumExtraGauge ? "EX_GAUGE" : "NONE";
}

/**
 * `06_戦闘状態遷移.md` のDECIDING〜COMPLETINGの基本形。R-ACT-01の優先順「気絶中：
 * 待機（チャージは付与時に既にキャンセル済み、`stun-grant-service.ts`）／凍結中：
 * 待機・チャージを維持（発動待ちのチャージがあれば`ChargeHeldByFreeze`を記録）／
 * 発動待ちのチャージ効果があれば予約より優先して発動する／EX予約ならEXスキルを
 * 使用する／AS予約なら使用可能なASを選ぶ／なければ待機する」を実装する。
 * R-ACT-02「気絶、凍結などによって使用を禁止されていない」はこの優先順自体が
 * 気絶・凍結中は`selectAsCandidate`/`isExUsable`へ到達させないことで構造的に
 * 満たす。R-ACT-03の一部（AS/EXのコスト消費、通常の待機によるAP1消費、
 * `Q-BTL-06`のEXゲージ全量消費による待機、チャージ開始・発動の無消費）だけを
 * 実装する。EXゲージ増加(R-ACT-04)、PS/Memory連鎖(M6)はこの関数の対象外。
 * `ActionStarted`が自身の解決スコープを開き（`08_ドメインイベント.md`
 * 「resolutionScopeId」はActionIdと対応する）、`ActionCompleted`までの全イベント
 * がそのrootEventIdを共有する。
 */
function resolveOneAction(
  actorUnitId: BattleUnitId,
  reservedActionType: ReservedActionKind,
  units: readonly BattleUnit[],
  definitions: BattleDefinitions,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  cycleNumber: number,
  exercise: ExerciseRuntime | undefined,
): ActionResolutionResult {
  const actor = requireUnit(units, actorUnitId);
  const actionId = recorder.nextActionId();
  const actionScope = recorder.nextResolutionScopeId();

  // R-ACT-01 #1: 気絶中は待機する。チャージのキャンセルはSTUN付与時点
  // （`effect-action-group-resolver.ts`のAPPLY_STATUS/STUN分岐）で既に完了して
  // いるため、ここへ到達した時点で`actor.charge`は常にundefinedのはず。
  if (isStunned(actor)) {
    return resolveWait(
      actor,
      reservedActionType,
      "STUNNED",
      chooseWaitResource(actor),
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    );
  }

  // R-ACT-01 #2/R-SKL-05: 凍結中は待機し、発動待ちのチャージがあれば維持
  // する（キャンセルしない、解除後の次の行動機会に発動）。`ChargeHeldByFreeze`は
  // `ActionWaited`自身のPS/Memory連鎖が解決した後・`ActionCompleting`より前の
  // 時点（`onWaitEstablished`フック）で、その時点の最新`units`から判定して
  // 記録する——呼び出し前の`actor`スナップショット
  // を参照すると、連鎖中にチャージが変化した場合を見逃す。
  if (isFrozen(actor)) {
    return resolveWait(
      actor,
      reservedActionType,
      "FROZEN",
      chooseWaitResource(actor),
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
      (context) => {
        const currentActor = requireUnit(context.units, context.actorUnitId);
        const freezeEffect = activeStatusEffect(currentActor, "FREEZE");
        if (currentActor.charge === undefined || freezeEffect === undefined) {
          return undefined;
        }
        return context.recorder.record({
          eventType: "ChargeHeldByFreeze",
          category: "FACT",
          turnNumber: context.turnNumber,
          cycleNumber: context.cycleNumber,
          actionId: context.actionId,
          resolutionScopeId: context.resolutionScopeId,
          parentEventId: context.parentEventId,
          rootEventId: context.rootEventId,
          sourceUnitId: context.actorUnitId,
          targetUnitIds: [context.actorUnitId],
          payload: {
            actorUnitId: context.actorUnitId,
            skillDefinitionId: currentActor.charge.skill.skillDefinitionId,
            startedActionId: currentActor.charge.startedActionId,
            freezeEffectInstanceId: freezeEffect.effectInstanceId,
          },
        });
      },
    );
  }

  // R-ACT-01 #3: 発動待ちのチャージ効果は予約されたAS/EXより優先して発動する。
  if (actor.charge !== undefined) {
    return resolveChargeRelease(
      actor,
      reservedActionType,
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    );
  }

  if (reservedActionType === "EX") {
    const exSkill = definitions.exSkillByUnit.get(actor.unitDefinitionId);
    if (exSkill === undefined) {
      throw new DomainValidationError(
        "unitDefinitionId",
        `references a UnitDefinitionId absent from the given exSkillByUnit: "${actor.unitDefinitionId}"`,
      );
    }
    // R-ACT-01 #4: 対象候補がなければEXは使用不能とし、待機する。消費リソースは
    // 他の待機経路と同じくAP残量で決める（`chooseWaitResource`）——AP1以上なら
    // 通常の待機としてAPを1消費し、EXゲージは満タンのまま次の周回で改めてEXを
    // 予約する（Q-EX-03）。EXゲージ全量消費はAP 0の場合だけである
    // （Q-BTL-06「APが0で行動順へ入った場合」）。
    // Q-BTL-06（Issue #943）: AP 0で予約したEXのゲージを手番までに減らされると、
    // 行動条件（AP 1以上／EXゲージ満タン／チャージ発動待ち）をすべて失う。この予約は
    // 除去せず、EXを使わずにゲージを残したまま無消費で待機する。
    const lostAllActionConditions =
      actor.currentAp < 1 && actor.currentExtraGauge < actor.maximumExtraGauge;
    if (
      lostAllActionConditions ||
      !isExUsable(exSkill, actor, units, definitions.unitDefinitions, evaluateActivationCondition)
    ) {
      return resolveWait(
        actor,
        reservedActionType,
        "EX_UNUSABLE",
        chooseWaitResource(actor),
        units,
        definitions,
        random,
        recorder,
        turnNumber,
        cycleNumber,
        actionId,
        actionScope,
        exercise,
      );
    }
    if (exSkill.resolution.kind === "CHARGE") {
      return resolveChargeStart(
        actor,
        exSkill,
        "EX",
        reservedActionType,
        units,
        definitions,
        random,
        recorder,
        turnNumber,
        cycleNumber,
        actionId,
        actionScope,
        exercise,
      );
    }
    return resolveSkillUse(
      actor,
      exSkill,
      "EX",
      reservedActionType,
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    );
  }

  const activeSkills = definitions.activeSkillsByUnit.get(actor.unitDefinitionId) ?? [];
  const selection = selectAsCandidate(
    activeSkills,
    actor,
    units,
    definitions.unitDefinitions,
    evaluateActivationCondition,
  );

  if (selection.kind === "WAIT") {
    return resolveWait(
      actor,
      reservedActionType,
      "NO_USABLE_ACTIVE_SKILL",
      chooseWaitResource(actor),
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    );
  }

  if (selection.skill.resolution.kind === "CHARGE") {
    return resolveChargeStart(
      actor,
      selection.skill,
      "AS",
      reservedActionType,
      units,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    );
  }

  return resolveSkillUse(
    actor,
    selection.skill,
    "AS",
    reservedActionType,
    units,
    definitions,
    random,
    recorder,
    turnNumber,
    cycleNumber,
    actionId,
    actionScope,
    exercise,
  );
}

/**
 * `06_戦闘状態遷移.md` のQUEUE_BUILDING〜ACTION_RESOLUTIONを、使用可能な行動が
 * 無くなるまで繰り返す（`createActionQueue` が空を返した時点で終了）。各1行動
 * 完了後にR-END-01タイミング#1（ユニットの1行動完了後）の勝敗判定を行い、
 * 確定した時点で残りの行動を打ち切る。PS/Memory連鎖(M6)は行わない。
 * `ActionQueueCreated`は周回ごとに発行し、ターンの解決スコープ（`turnRootEventId`）
 * を共有する。行動自体（`ActionStarted`以降）は自分自身の解決スコープを新しく開く。
 */
export function resolveActionPhase(
  allyUnits: readonly BattleUnit[],
  enemyUnits: readonly BattleUnit[],
  definitions: BattleDefinitions,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  turnRootEventId: DomainEventId,
  turnScopeParentEventId: DomainEventId,
  /** R-TEX-02: 戦術演習だけが持つ演習状態。未指定なら通常戦闘（スコア計上なし）。 */
  exercise?: ExerciseRuntime,
  /**
   * R-TWR-03: 総力戦だけが持つ編成状態。出撃中の編成の全滅を検出したら、決着しなくても
   * そのターンの行動フェーズを打ち切る（同 #4）。
   */
  totalWarFormations?: TotalWarFormations,
): ActionPhaseResult {
  let units: readonly BattleUnit[] = [...allyUnits, ...enemyUnits];
  let formations = totalWarFormations;
  let cycleNumber = 0;
  let turnScopeParent = turnScopeParentEventId;

  // R-ACT-03: AS・PS・EXのコストは1以上であり、Catalog検証（`createCost`/
  // JSON Schema）がコスト0の定義を生成前に拒否する。このガードは、それでも
  // コスト0相当のASが紛れ込んだ場合(不正データ、将来のバグ)への多層防御。
  // costが0だと`consumeAp`が no-op になり、そのユニットのAPはキュー適格判定
  // (`isQueueEligible`)を通過し続け、周回を再生成するたびに再度選ばれてしまう。
  // 通常規則(cost>=1、WAITは必ずAP 1を消費)ではターン内の総周回数は開始時APの
  // 合計を超えないため、それを上回った時点で無限周回と判断し、規定ターン上限を
  // 経由せずこのターン内で即座に検出する(`resolveActionPhase`はターンをまたがない)。
  // R-SKL-05: チャージ効果発動はAP・EXゲージを消費しないため、チャージ開始の
  // AP消費1回につき最大2周回（開始+発動）を要する。安全上限を2倍にして、
  // 正当なチャージ多用を誤検知しないようにする。
  const maxCyclesPerTurn = units.reduce((sum, unit) => sum + unit.maximumAp, 0) * 2 + 1;

  for (;;) {
    const queue = createActionQueue(units);
    if (queue.entries.length === 0) {
      break;
    }
    cycleNumber += 1;
    if (cycleNumber > maxCyclesPerTurn) {
      throw new DomainValidationError(
        "resolveActionPhase.cycleNumber",
        `exceeded the maximum possible cycles for this turn (${maxCyclesPerTurn}, derived from the total starting AP across all units); a 0-cost action is preventing forward progress`,
      );
    }

    const queueCreated = recorder.record({
      eventType: "ActionQueueCreated",
      category: "FACT",
      turnNumber,
      cycleNumber,
      resolutionScopeId: recorder.nextResolutionScopeId(),
      parentEventId: turnScopeParent,
      rootEventId: turnRootEventId,
      payload: {
        cycleNumber,
        reservations: queue.entries.map((entry) => ({
          battleUnitId: entry.battleUnitId,
          reservedActionKind: entry.reservedActionKind,
          actionSpeed: requireUnit(units, entry.battleUnitId).combatStats.actionSpeed,
        })),
      },
    });
    turnScopeParent = queueCreated.eventId;

    // `remaining`は「まだ処理していないこの周回の予約」。`06_戦闘状態遷移.md`
    // 「戦闘不能者の除去」: 行動完了ごとにここから戦闘不能者を即時除去する
    // （dequeue時の`isDefeated`判定は本来届かないはずの防御的判定として残す）。
    let remaining = queue.entries;

    while (remaining.length > 0) {
      const reservation = remaining[0]!;
      remaining = remaining.slice(1);

      if (isDefeated(requireUnit(units, reservation.battleUnitId))) {
        continue;
      }

      const beforeActionUnits = units;
      const resolution = resolveOneAction(
        reservation.battleUnitId,
        reservation.reservedActionKind,
        units,
        definitions,
        random,
        recorder,
        turnNumber,
        cycleNumber,
        exercise,
      );
      units = resolution.units;

      // 戦闘不能者の除去（`06_戦闘状態遷移.md`）とR-ORD-01適格性の喪失
      // （Issue #180）を、除去対象と理由が安定するまで
      // 1件ずつ再評価しながら処理する（ある除去のPS/
      // Memory連鎖が他の予約の適格性・生死を変え得るため、事前に一括計算した
      // リストをそのまま使うと反映されない）。
      const removal = resolveReservationRemovals(remaining, units, {
        definitions,
        random,
        recorder,
        turnNumber,
        cycleNumber,
        parentEventId: resolution.completedEventId,
        rootEventId: resolution.rootEventId,
        ...(exercise !== undefined ? { exercise } : {}),
      });
      remaining = removal.remaining;
      units = removal.units;
      const causeEventId = removal.lastEventId;

      // R-ORD-04: 現在の1行動(とPS/Memory連鎖)完了・戦闘不能者除去の後、未行動者の
      // 行動速度が実際に変わっていた場合だけ並べ直す。予約種別(AS/EX)は
      // `reorderRemainingQueue`が維持する。
      if (remaining.length > 0) {
        const speedChanged = remaining.some(
          (entry) =>
            requireUnit(beforeActionUnits, entry.battleUnitId).combatStats.actionSpeed !==
            requireUnit(units, entry.battleUnitId).combatStats.actionSpeed,
        );
        if (speedChanged) {
          const before = remaining.map((entry) => ({
            battleUnitId: entry.battleUnitId,
            actionSpeed: requireUnit(beforeActionUnits, entry.battleUnitId).combatStats.actionSpeed,
          }));
          const reordered = reorderRemainingQueue(remaining, units);
          const after = reordered.map((entry) => ({
            battleUnitId: entry.battleUnitId,
            actionSpeed: requireUnit(units, entry.battleUnitId).combatStats.actionSpeed,
          }));
          recorder.record({
            eventType: "ActionQueueReordered",
            category: "FACT",
            turnNumber,
            cycleNumber,
            resolutionScopeId: resolution.actionScope,
            parentEventId: causeEventId,
            rootEventId: resolution.rootEventId,
            payload: { before, after },
          });
          remaining = reordered;
        }
      }

      const checkpoint = passCompletionCheckpoint(
        { ...(exercise !== undefined ? { exercise } : {}), ...formationsOf(formations) },
        units,
        false,
        {
          recorder,
          turnNumber,
          cycleNumber,
          resolutionScopeId: resolution.actionScope,
          rootEventId: resolution.rootEventId,
          parentEventId: resolution.completedEventId,
        },
      );
      formations = checkpoint.totalWarFormations;
      if (checkpoint.completion !== undefined || checkpoint.awaitingDeployment) {
        return phaseResult(units, checkpoint.completion, formations);
      }
    }
  }

  return phaseResult(units, undefined, formations);
}

function formationsOf(formations: TotalWarFormations | undefined): {
  readonly totalWarFormations?: TotalWarFormations;
} {
  return formations !== undefined ? { totalWarFormations: formations } : {};
}

function phaseResult(
  units: readonly BattleUnit[],
  result: CompletionCheckResult | undefined,
  formations: TotalWarFormations | undefined,
): ActionPhaseResult {
  const { ally, enemy } = splitBySide(units);
  return { allyUnits: ally, enemyUnits: enemy, result, ...formationsOf(formations) };
}
