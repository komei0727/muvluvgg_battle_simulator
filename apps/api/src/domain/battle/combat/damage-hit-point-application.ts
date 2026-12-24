import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import {
  NO_RESERVATIONS,
  selectDeathSurvival,
  type AttackDeathSurvivalEntry,
  type DeathSurvivalSelection,
} from "./defensive-intervention-policy.js";
import { evaluateFormula, recordDamageResult } from "../skill/formula-evaluator.js";
import { createHitPoint, truncateFraction } from "../model/resource-gauge.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { recordExerciseScoreIfAny } from "../events/exercise-score-recording.js";
import {
  markBreakPendingIfDeferred,
  requireResolveBreak,
  requiresBreakResolution,
} from "../events/break-resolution.js";
import type { DamageEventContext, DamageStep } from "./damage-event-context.js";
import { consumeAndExpire, driveRemovalSteps, findUnit } from "./damage-hit-chain.js";
import { absorbBeforeHitPointsSteps } from "./damage-absorption.js";
import { accumulateDamageDealt, withDamageDealtDelta } from "./damage-dealt-accumulation.js";
import type { HitObservationProfile } from "./damage-hit-observation.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/**
 * `applyConfirmedDamageSteps`の結果。`APPLIED`以外は吸収の途中でPS/Memory連鎖が前提を
 * 崩したことを表し、`INTERRUPT`（使用者の戦闘不能）は残りのヒットも中断させる。
 */
export type ConfirmedDamageApplication = {
  readonly kind: "APPLIED" | "INTERRUPT" | "SKIP";
  readonly lastEventId: DomainEventId;
  /**
   * R-INT-03（DMG-006）: この適用が発行した`DamageApplied`のID。反射は「元ダメージの
   * 確定後」に発生するため、`ReflectedDamageGenerated`の直接の契機（`parentEventId`）と
   * してこれを使う。`kind`が`APPLIED`の場合だけ存在する。
   */
  readonly damageAppliedEventId?: DomainEventId;
};

/**
 * R-DMG-05 #6〜#8 ＋ R-SHD-02/R-SUB-01: 確定した1ヒットのダメージ量を実際に適用する
 * （吸収先への振り分け → HP → `HitPointReduced` → `DamageApplied` →（致死なら）
 * `UnitDefeated` → PS/Memory連鎖 → R-EFF-07の`OUTGOING_HIT`/`INCOMING_HIT`消費）。
 *
 * `observeHitSteps`と同じ理由で、通常ヒットとサブユニット追加ダメージ（DMG-005）が
 * **同じ適用経路**を共有する。呼び出し側の違いは`finalDamage`をどう計算したかだけである。
 */
export function* applyConfirmedDamageSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  attackerUnitId: BattleUnitId,
  targetUnitId: BattleUnitId,
  profile: Pick<
    HitObservationProfile,
    "effectActionDefinitionId" | "hitIndex" | "damageType" | "piercing"
  >,
  finalDamage: number,
  parentEventId: DomainEventId,
  options: {
    /**
     * R-INT-03（DMG-006）: 反射ダメージの適用。`DamageApplied`へ`isReflectedDamage: true`を
     * 載せ、R-EFF-07のヒット消費（`OUTGOING_HIT`/`INCOMING_HIT`）を行わない — 反射は
     * 命中判定を持つヒットではなく（`HitConfirmed`も`DamageWillBeApplied`も伴わない）、
     * 消費条件が数える「攻撃」に当たらないためである。
     */
    readonly isReflectedDamage?: true;
    /**
     * R-LNK-03（DMG-007）: リンクダメージの適用。`DamageApplied`へ`isLinkedDamage: true`を
     * 載せ、`isReflectedDamage`とまったく同じ理由でR-EFF-07のヒット消費
     * （`OUTGOING_HIT`/`INCOMING_HIT`）を行わない — リンクは命中判定を持つヒットではなく、
     * 消費条件が数える「攻撃」に当たらない。
     */
    readonly isLinkedDamage?: true;
    /**
     * R-LNK-01第3項／R-LNK-02第5項: 元ダメージのシールド適用可否を引き継ぐ。
     * `false`ならシールド・サブユニットへ一切振り分けずHPへ直接向かう（毒・炎上など
     * もともとシールドで受けられないダメージのリンク先での扱い）。既定は`true`。
     */
    readonly shieldApplicable?: boolean;
  } = {},
): Generator<DamageStep, ConfirmedDamageApplication, readonly BattleUnit[] | undefined> {
  let lastEventId = parentEventId;
  const targetBeforeAbsorption = findUnit(working, targetUnitId, "hits[].targetUnitId");

  // R-LNK-02第5項: 元ダメージがシールド対象外なら、リンク先でもシールド対象外にする
  // （全量がHPへ直接向かう。`continuous-damage-service.ts`が炎上・毒を吸収経路へ
  // 渡さないのと同じ扱い）。
  const shieldApplicable = options.shieldApplicable !== false;
  const absorption = yield* absorbBeforeHitPointsSteps(
    context,
    working,
    attackerUnitId,
    targetUnitId,
    profile.damageType,
    shieldApplicable ? finalDamage : 0,
    lastEventId,
    { effectActionDefinitionId: profile.effectActionDefinitionId, hitIndex: profile.hitIndex },
    {
      continueAfterSourceDefeat:
        options.isLinkedDamage === true || options.isReflectedDamage === true,
      shieldIgnoreRate: profile.piercing.shieldIgnoreRate,
    },
  );
  // R-DMG-03／Q-SRV-01: シールド無視はダメージの一部をHPへ直通させるのではなく、
  // 吸収体の機能分を減らす。`hpDirectDamage`はHPへ通った量のうち、無視がなければ
  // 吸収体が受け止めていた分（シールド対象外のダメージでは全量）である。
  const hpDirectDamage = shieldApplicable ? absorption.shieldBypassedDamage : finalDamage;
  lastEventId = absorption.lastEventId;
  if (absorption.interruption !== "NONE") {
    // 吸収イベントの連鎖が使用者を戦闘不能にした（R-SKL-01「未解決効果を中断する」）、
    // または対象を戦闘不能にした（R-ACTN-01 #2）場合、このヒットはHPへ到達しない。
    // 既に解決した吸収（`ShieldConsumed`/`SubUnitDamaged`が自身のStateDeltaで記録済み）は
    // そのまま残し、`HitPointReduced`以降のイベントは発行しない。
    // R-SKL-08: 確定した`DamageApplied`を持たないヒットは、他の不成立ヒットと同じく
    // 直前結果へ0を記録する（以前の成功結果を透けて見せないため）。
    recordDamageResult(context.damageResults, attackerUnitId, targetUnitId, 0, context.skillUseId);
    return { kind: absorption.interruption, lastEventId };
  }

  // 吸収の連鎖（`ShieldConsumed`/`SubUnitDamaged`/`EffectExpired`）の解決後の
  // 最新状態からHPを起点にする。
  const targetAfterAbsorption = working.get(targetUnitId) ?? targetBeforeAbsorption;
  const absorbedBeforeHitPoints =
    absorption.typedShieldAbsorbed + absorption.untypedShieldAbsorbed + absorption.subUnitAbsorbed;

  const hpBefore = targetAfterAbsorption.currentHp;
  // R-SHD-02 #5: 吸収先を通り抜けた残りがHPへ向かう（`hpDirectDamage`を含む）。
  const hitPointDamage = finalDamage - absorbedBeforeHitPoints;
  // R-INT-01 #5（DMG-006）: HPが0へ落ちる量が確定したこの時点で致死耐えを評価する
  // （「致死かどうか」はここで初めて決まる）。成立すれば`survivalHp`（Formula評価結果を
  // R-NUM-02で整数化し、1以上・現在HP以下へ収めた値）でHPを止める。
  // 元々0（既に戦闘不能。`includeDefeated: true`で到達しうる）の対象は「致死ダメージを
  // 受けた」に当たらないため耐えの対象にしない — R-INT-01は蘇生規則を持たない。
  //
  // この判定はこの関数を通る全てのダメージ（通常ヒット・R-SUB-02の追加ヒット・
  // R-INT-03の反射）へ一様に効く。継続ダメージ（R-DOT-01〜04、
  // `continuous-damage-service.ts`）はR-INT-01が介入の評価点として定める
  // `DamageWillBeApplied`を発行せず、この適用経路自体を通らないため対象外である
  // （R-DOT-01「ダメージ軽減・増加、属性相性の影響を受けない」と同じ、継続ダメージが
  // ダメージpipelineの外にあることの帰結）。
  //
  // 耐えは1ヒットではなく1回の攻撃を守る。同じ攻撃で既に致死を耐えた対象は、台帳の耐えで
  // 残りのヒットもHPを止め、回数の消費・回復を繰り返さない（消費は攻撃の終了時に
  // `settleAttackDeathSurvivalsSteps`が1回分行う）。
  const wouldBeLethal = hpBefore > 0 && hpBefore - hitPointDamage <= 0;
  const ledger = context.attackDeathSurvivals;
  const protectingEntry = wouldBeLethal ? ledger?.get(targetUnitId) : undefined;
  const survival = !wouldBeLethal
    ? undefined
    : (protectingEntry?.selection ??
      selectDeathSurvival(
        targetAfterAbsorption,
        () => context.reservedDeathSurvivals?.(targetUnitId) ?? NO_RESERVATIONS,
      ));
  const firstSurvivalInAttack = survival !== undefined && protectingEntry === undefined;
  if (firstSurvivalInAttack && ledger !== undefined) {
    ledger.set(targetUnitId, {
      selection: survival,
      usedOrder: context.recorder.getEvents().length,
      state: "PENDING",
    });
  }
  const survivalHp =
    survival === undefined
      ? 0
      : Math.min(
          hpBefore,
          Math.max(
            1,
            truncateFraction(
              evaluateFormula(
                survival.survivalHp,
                {
                  skillSource: targetAfterAbsorption,
                  target: targetAfterAbsorption,
                  allUnits: Array.from(working.values()),
                  ...(context.exercise !== undefined ? { exercise: context.exercise } : {}),
                },
                "deathSurvival.survivalHp",
              ),
            ),
          ),
        );
  const hpAfter = survival !== undefined ? survivalHp : Math.max(0, hpBefore - hitPointDamage);
  // R-SHD-03第2項「HPを0未満にせず、超過分を破棄する」。致死耐えで適用されなかった分も
  // ここが説明する（`08_ドメインイベント.md`ダメージイベント不変条件#6の保存則は
  // そのまま成立する）。
  const discardedDamage = hitPointDamage - (hpBefore - hpAfter);
  const targetAfterHitPoints: BattleUnit = {
    ...targetAfterAbsorption,
    // R-NUM-02: `combatStats.maximumHp`は全精度（R-STA-01/R-NUM-01）で保持されるため、
    // HPゲージへ渡す境界で最大値を0方向へ切り捨てて整数化する。
    currentHp: createHitPoint(
      hpAfter,
      truncateFraction(targetAfterAbsorption.combatStats.maximumHp),
    ),
  };
  // R-TEX-03: 演習の敵のHP0到達はブレイクとして解決する。`UnitBroken`以降の全イベント
  // （撃破トリガー・解除・強化・復活）は`BreakResolutionService`が発行するため、ここでは
  // 「このヒットの後段でブレイク解決を駆動する」ことだけを覚えておく。R-TEX-08により
  // 致死耐えが成立したヒットはそもそもこの分岐へ入らない（HPが`survivalHp`で止まる）。
  // 保留中（`breakPending`）の敵へ命中したヒットでは`isDefeated`が前後とも偽になるため、
  // 0への「到達」が再度起きず、2回目のブレイクにならない（R-TEX-03 #7）。
  const reachedZeroHp = !isDefeated(targetAfterAbsorption) && isDefeated(targetAfterHitPoints);
  const breakResolution =
    reachedZeroHp && requiresBreakResolution(context.exercise, targetAfterHitPoints)
      ? requireResolveBreak(context.resolveBreak, "damageEventContext.resolveBreak")
      : undefined;
  // R-TEX-06 #4.3: 保留する場合は、このヒットのイベントを発行する**前**に印を立てる
  // （`markBreakPendingIfDeferred`のコメント参照）。これにより`HitPointReduced`／
  // `DamageApplied`の候補検出も、`defeated` payloadも、保留中の敵を生存として扱う。
  const updatedTarget =
    breakResolution === undefined
      ? targetAfterHitPoints
      : markBreakPendingIfDeferred(context.exercise, targetAfterHitPoints);
  working.set(targetUnitId, updatedTarget);
  // Issue #700: 対象のHP反映後に読むため、自傷（付与者＝対象）でも更新後の対象へ加算される。
  const attackerBeforeAccumulation = working.get(attackerUnitId);
  const damageDealt =
    attackerBeforeAccumulation === undefined
      ? undefined
      : accumulateDamageDealt(attackerBeforeAccumulation, hitPointDamage);
  if (damageDealt !== undefined) {
    working.set(attackerUnitId, damageDealt.unit);
  }
  // R-SKL-08＋G-10／RES-003A: 確定した結果を直前結果と`SUM_DAMAGE_*`の累計へ記録する。
  // `BattleUnit`の永続フィールドではないため、StateDelta・独立Reducer復元の対象にはならない。
  recordDamageResult(
    context.damageResults,
    attackerUnitId,
    targetUnitId,
    finalDamage,
    context.skillUseId,
  );

  // `08_ドメインイベント.md`「HitPointReduced」(RES-005): HPを減らした後、R-DMG-05の
  // 並び上は`DamageCalculated`と`DamageApplied`の間に発行する。HP変化のStateDeltaは
  // ここに持たせる — `DamageApplied`にも同じdeltaを付けると独立Reducer復元が同じ変化を
  // 二重適用してしまうため。
  const hitPointReduced = context.recorder.record({
    eventType: "HitPointReduced",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: context.skillUseId,
    ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: lastEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: attackerUnitId,
    targetUnitIds: [targetUnitId],
    targetMaximumHp: { [targetUnitId]: updatedTarget.combatStats.maximumHp },
    payload: {
      effectActionDefinitionId: profile.effectActionDefinitionId,
      hitIndex: profile.hitIndex,
      targetUnitId,
      hitPointDamage: hpBefore - hpAfter,
      hpBefore,
      hpAfter,
    },
    stateDelta: {
      units: withDamageDealtDelta(
        { [targetUnitId]: { hp: { before: hpBefore, after: hpAfter } } },
        attackerUnitId,
        damageDealt?.change,
      ),
    },
  });

  const damageApplied = context.recorder.record({
    eventType: "DamageApplied",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: context.skillUseId,
    ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: hitPointReduced.eventId,
    rootEventId: context.rootEventId,
    sourceUnitId: attackerUnitId,
    targetUnitIds: [targetUnitId],
    targetMaximumHp: { [targetUnitId]: updatedTarget.combatStats.maximumHp },
    payload: {
      effectActionDefinitionId: profile.effectActionDefinitionId,
      hitIndex: profile.hitIndex,
      targetUnitId,
      // 「自身がアクティブスキルで攻撃された後」を`EVENT_PAYLOAD`で読むtriggerが
      // 参照する。スキル種別へ帰属しない経路（継続ダメージ等）では未指定のまま。
      ...(context.skillType === undefined ? {} : { skillType: context.skillType }),
      calculatedDamage: finalDamage,
      // R-SHD-02/03（DMG-004）＋R-SUB-01（DMG-005）: 適用先ごとの内訳。
      // `typedShieldAbsorbed + untypedShieldAbsorbed + subUnitAbsorbed + hitPointDamage +
      // discardedDamage === calculatedDamage`（`08_ドメインイベント.md`不変条件#6）。
      hpDirectDamage,
      typedShieldAbsorbed: absorption.typedShieldAbsorbed,
      untypedShieldAbsorbed: absorption.untypedShieldAbsorbed,
      subUnitAbsorbed: absorption.subUnitAbsorbed,
      discardedDamage,
      hitPointDamage: hpBefore - hpAfter,
      hpBefore,
      hpAfter,
      defeated: isDefeated(updatedTarget),
      ...(options.isReflectedDamage === true ? { isReflectedDamage: true as const } : {}),
      ...(options.isLinkedDamage === true ? { isLinkedDamage: true as const } : {}),
    },
  });

  // R-SKL-01/02: このヒットが発行した事実イベントそれぞれからのPS即時連鎖を、
  // 発生順に（DamageApplied→UnitDefeatedがあればその後）次のヒットへ進む前に解決する。
  // 致死ヒットでも`DamageApplied`起点のPS（例:「味方がダメージを受けた時」）を
  // `UnitDefeated`だけに上書きして見逃さないよう、両方を個別にフックへ渡す。
  // `UnitDefeated`は「HPが0へ遷移した」ヒットだけが発行する — `includeDefeated: true`では
  // 既に戦闘不能な対象へもヒットが続くため、判定基準は吸収連鎖の解決後
  // （`targetAfterAbsorption`）の状態にする。
  // R-TEX-02: HPへ向かった量（オーバーキル・致死耐えで適用されなかった分を含む
  // `hitPointDamage`）を、ブレイク解決（R-TEX-03、`UnitDefeated`相当の位置）より前に
  // 計上する — `UnitBroken`が「その時点の累計スコア」を運ぶためである。計上が
  // 発生しなければ`damageApplied.eventId`がそのまま返る。
  lastEventId = recordExerciseScoreIfAny(
    context.exercise,
    context,
    targetAfterAbsorption,
    hitPointDamage,
    hpAfter,
    damageApplied.eventId,
  );
  // `FreezeRemoved`（と、あればそのカスケード）と吸収イベント（およびその枯渇失効）は
  // このヒットのHP適用より前に既に連鎖通知済みのため含めない。
  // `ExerciseScoreAccumulated`はPS/Memory連鎖へ通知しない — 契機にできる
  // `TriggerDefinition`が存在しない観測専用のイベントだからである。
  const factEvents: BattleDomainEvent[] = [hitPointReduced, damageApplied];
  if (reachedZeroHp && breakResolution === undefined) {
    const unitDefeated = context.recorder.record({
      eventType: "UnitDefeated",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      skillUseId: context.skillUseId,
      ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: damageApplied.eventId,
      rootEventId: context.rootEventId,
      sourceUnitId: attackerUnitId,
      targetUnitIds: [targetUnitId],
      payload: { unitId: targetUnitId, causeEventId: damageApplied.eventId },
    });
    factEvents.push(unitDefeated);
    lastEventId = unitDefeated.eventId;
  } else if (survival !== undefined) {
    // R-INT-01 #5（DMG-006）: 致死耐えが成立したヒットは`UnitDefeated`の代わりに
    // `LethalDamageSurvived`を発行する（両者は排他 — HPは`survivalHp`で止まっているため
    // 上の`isDefeated(updatedTarget)`は常にfalseになる）。
    const survived = context.recorder.record({
      eventType: "LethalDamageSurvived",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      skillUseId: context.skillUseId,
      ...(context.attackId !== undefined ? { attackId: context.attackId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: damageApplied.eventId,
      rootEventId: context.rootEventId,
      sourceUnitId: attackerUnitId,
      targetUnitIds: [targetUnitId],
      payload: {
        effectInstanceId: survival.effectInstanceId,
        effectActionDefinitionId: survival.effectActionDefinitionId,
        battleUnitId: targetUnitId,
        lethalDamage: hitPointDamage,
        hpBefore,
        survivalHp,
      },
    });
    factEvents.push(survived);
    lastEventId = survived.eventId;
  }

  // PS/Memory自身のEffectSequence解決（callback未指定）では、これらのFACTイベントを
  // `effect-action-group-resolver.ts`が`innerEvents`としてEffectAction完了時に
  // まとめてdriverへ渡すため、ここでは`yield`しない。
  if (context.onFactEventForPassiveChain !== undefined) {
    for (const factEvent of factEvents) {
      const updatedUnits = context.onFactEventForPassiveChain(
        factEvent,
        Array.from(working.values()),
      );
      for (const unit of updatedUnits) {
        working.set(unit.battleUnitId, unit);
      }
    }
  }

  // R-TEX-03／05／06: 撃破契機の解決（上の`factEvents`通知）と同じ位置から、同一の
  // 解決ステップ内でブレイク〜復活を原子的に完了させる。`working`は復活後（解除・強化・
  // 全回復済み）の敵を持つため、多段ヒットの残りは復活後の敵へ命中する（R-TEX-06 #4）。
  if (breakResolution !== undefined) {
    const resolved = yield* driveRemovalSteps(
      context,
      working,
      breakResolution(targetUnitId, Array.from(working.values()), damageApplied.eventId, {
        sourceUnitId: attackerUnitId,
      }),
    );
    lastEventId = resolved.lastEventId;
  }

  // R-INT-01 #5: 攻撃の台帳を持たない解決（単体のヒット適用）は、耐えたヒットの直後に
  // 回数を1消費する。台帳を持つ攻撃は、攻撃の終了時に1回分だけ消費する。回復は
  // `ON_SURVIVAL`ならこの攻撃で最初に耐えたヒットの直後に1回だけ行う。
  if (survival !== undefined && firstSurvivalInAttack) {
    if (ledger === undefined) {
      lastEventId = yield* consumeAndExpire(
        context,
        working,
        targetUnitId,
        "LETHAL_DAMAGE",
        lastEventId,
        survival.effectInstanceId,
      );
    }
    if (ledger === undefined || survival.healTiming === "ON_SURVIVAL") {
      lastEventId = yield* healAfterSurvivalSteps(
        context,
        working,
        targetUnitId,
        survival,
        lastEventId,
      );
    }
  }

  // R-EFF-07: このヒットがMISSでなく確定した時点でOUTGOING_HIT（攻撃者側）/
  // INCOMING_HIT（対象側）を消費する。R-HIT-04の回避効果（EVASION/HIT_EVASION）は
  // この一括消費の対象外で、`consumeEffectDurations`が常に除外する — Nヒット回避は
  // 自身が回避した被ヒットでだけ消費するため。
  // R-INT-03（DMG-006）: 反射ダメージは命中判定を持つヒットではないため消費しない。
  if (options.isReflectedDamage !== true && options.isLinkedDamage !== true) {
    lastEventId = yield* consumeAndExpire(
      context,
      working,
      attackerUnitId,
      "OUTGOING_HIT",
      lastEventId,
    );
    lastEventId = yield* consumeAndExpire(
      context,
      working,
      targetUnitId,
      "INCOMING_HIT",
      lastEventId,
    );
  }
  return { kind: "APPLIED", lastEventId, damageAppliedEventId: damageApplied.eventId };
}

/**
 * R-INT-01 #5: 攻撃の終了時に、その攻撃で致死を耐えた各ユニットの耐えを1回分ずつ消費し
 * （R-EFF-07の`LETHAL_DAMAGE`。耐えに使ったインスタンスだけ）、回復時点が`AFTER_ATTACK`の
 * 耐えはその後に1回だけ回復する。済ませた耐えは台帳に残し、同じ攻撃の後続（保留した
 * R-SUB-02の追加ヒット）でも同じ耐えでHPを止められるようにする。
 */
export function* settleAttackDeathSurvivalsSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  uses: Iterable<readonly [BattleUnitId, AttackDeathSurvivalEntry]>,
  parentEventId: DomainEventId,
): Generator<DamageStep, DomainEventId, readonly BattleUnit[] | undefined> {
  let lastEventId = parentEventId;
  for (const [unitId, entry] of uses) {
    if (entry.state !== "PENDING") {
      continue;
    }
    // 予約から外すことと残数の減算は、通知を挟まず続けて行う。
    entry.state = "SETTLING";
    lastEventId = yield* consumeAndExpire(
      context,
      working,
      unitId,
      "LETHAL_DAMAGE",
      lastEventId,
      entry.selection.effectInstanceId,
    );
    const survivor = working.get(unitId);
    if (
      entry.selection.healTiming === "AFTER_ATTACK" &&
      survivor !== undefined &&
      !isDefeated(survivor)
    ) {
      lastEventId = yield* healAfterSurvivalSteps(
        context,
        working,
        unitId,
        entry.selection,
        lastEventId,
      );
    }
    entry.state = "SETTLED";
  }
  return lastEventId;
}

/**
 * `healAfterSurvival`（`ACT_KOTOHA_REBEL_PS2_DEATH_SURVIVAL`の最大HP65%回復など）を
 * R-HEAL-01の手順で適用する。`combat/`は`lifecycle/`へ到達できないため、呼び出し側が
 * 注入するhookへ委譲する（未指定なら耐えるだけで回復しない）。
 */
function* healAfterSurvivalSteps(
  context: DamageEventContext,
  working: Map<BattleUnitId, BattleUnit>,
  targetUnitId: BattleUnitId,
  survival: DeathSurvivalSelection,
  parentEventId: DomainEventId,
): Generator<DamageStep, DomainEventId, readonly BattleUnit[] | undefined> {
  if (survival.healAfterSurvival === null || context.applyDeathSurvivalHeal === undefined) {
    return parentEventId;
  }
  const healed = yield* driveRemovalSteps(
    context,
    working,
    context.applyDeathSurvivalHeal(
      targetUnitId,
      survival.effectActionDefinitionId,
      survival.healAfterSurvival,
      Array.from(working.values()),
      parentEventId,
    ),
  );
  return healed.lastEventId;
}
