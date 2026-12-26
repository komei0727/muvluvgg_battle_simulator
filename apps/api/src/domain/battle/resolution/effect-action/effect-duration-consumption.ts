import type { ChainNotification } from "../../events/marker-reduction-notice.js";
import type {
  DamageEventContext,
  FollowUpAttackCapture,
} from "../../combat/damage-application-service.js";
import {
  emitEffectConsumptionChangedEvents,
  expireEffectsSteps,
  type ExpirationSeed,
} from "../../effects/duration-expiry-service.js";
import {
  consumeEffectDurations,
  isHiddenFromSkillUse,
  type ConsumptionChange,
} from "../../model/applied-effect-duration.js";
import type { ConsumptionKind, DamageType } from "../../../catalog/definitions/catalog-enums.js";
import {
  eventContextOf,
  type AttackConsumptionScope,
  type EffectActionGroupContext,
} from "./effect-action-group-context.js";

export type { AttackConsumptionScope };
import { isDefeated, type BattleUnit } from "../../model/battle-unit.js";
import type { AppliedEffect } from "../../model/applied-effect.js";
import type { BattleUnitId } from "../../../shared/ids.js";
import type { DomainEventId, EffectInstanceId } from "../../../shared/event-ids.js";
import type {
  AttackDeathSurvivalEntry,
  AttackDeathSurvivalLedger,
} from "../../combat/defensive-intervention-policy.js";
import {
  OUTSIDE_ATTACK,
  type AttackStartHitPoints,
  type DamageExecutionRecord,
} from "../../combat/damage-execution-record.js";

/**
 * `NEXT_OUTGOING_ATTACK`/`NEXT_INCOMING_ATTACK`は「効果ownerが次に攻撃/攻撃対象に
 * なった時点」で消費するが（R-EFF-07）、`14_Catalog定義スキーマ.md`「上限に到達した
 * 効果は、該当するEffectActionの解決後に失効する」契約により、実際の除去・CombatStat
 * 再計算はその攻撃（EffectAction）自身の解決が終わるまで遅延させる必要がある。即時に
 * 除去すると、その効果が本来押し上げるはずの会心率・攻撃力・防御力等が、まさにその
 * 効果を消費させた攻撃自身の計算から失われてしまう（実Catalogの
 * `ACT_FEE_ACTOR_PS1_CRIT_UP`/`ACT_LAURA_MOUNTAIN_PS1_ATK_BUFF`等、
 * `NEXT_OUTGOING_ATTACK`/`NEXT_INCOMING_ATTACK`を持つ`APPLY_STAT_MOD`が該当）。
 * `OUTGOING_HIT`/`INCOMING_HIT`はヒット確定後に消費するため、消費時点でそのヒット自身の
 * 計算は既に終わっており、この遅延は不要（即時失効のまま）。
 */
const DEFERRED_EXPIRY_CONSUMPTION_KINDS: ReadonlySet<ConsumptionKind> = new Set([
  "NEXT_OUTGOING_ATTACK",
  "NEXT_INCOMING_ATTACK",
]);

/** `siblings`を渡すと、同じstepの攻撃としてそこへ加わる。 */
export function createAttackConsumptionScope(
  siblings: AttackConsumptionScope[] = [],
  attackStartHitPoints: AttackStartHitPoints = OUTSIDE_ATTACK,
): AttackConsumptionScope {
  const scope: AttackConsumptionScope = {
    attackId: undefined,
    consumedInstanceKeys: new Set(),
    pendingExpirySeeds: [],
    siblings,
    deathSurvivals: new Map(),
    attackStartHitPoints,
    finished: false,
  };
  siblings.push(scope);
  return scope;
}

export function instanceKeyOf(seed: {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
}): string {
  return `${seed.battleUnitId}|${seed.effectInstanceId}`;
}

/**
 * R-EFF-07: この攻撃の計算から除く効果。同じstepの攻撃が使い切って失効を待っている
 * インスタンスのうち、この攻撃自身は消費していないもの。
 */
export function suspendedEffectInstanceIdsFor(
  scope: AttackConsumptionScope,
): ReadonlySet<EffectInstanceId> {
  const suspended = new Set<EffectInstanceId>();
  for (const sibling of scope.siblings) {
    for (const seed of sibling.pendingExpirySeeds) {
      if (!scope.consumedInstanceKeys.has(instanceKeyOf(seed))) {
        suspended.add(seed.effectInstanceId);
      }
    }
  }
  return suspended;
}

/**
 * R-INT-01 #5: 別の攻撃が耐えに使い、まだ消費していない致死耐えの回数（効果インスタンスごと）。
 * 同じstepのまだ終わっていない攻撃と、追加ヒット（R-SUB-02）の解決まで精算を待っている攻撃
 * （`heldAttackScopes`。後続stepの別DAMAGEからも見える）を数える。
 */
export function reservedDeathSurvivalsFor(
  context: EffectActionGroupContext,
  battleUnitId: BattleUnitId,
  own?: DamageExecutionRecord & Partial<Pick<AttackConsumptionScope, "siblings">>,
): ReadonlyMap<EffectInstanceId, number> {
  const ledgers = new Set<AttackDeathSurvivalLedger>(
    context.heldAttackScopes?.map((held) => held.deathSurvivals) ?? [],
  );
  for (const sibling of own?.siblings ?? []) {
    if (!sibling.finished) {
      ledgers.add(sibling.deathSurvivals);
    }
  }
  if (own !== undefined) {
    ledgers.delete(own.deathSurvivals);
  }
  return reservedDeathSurvivalsIn(ledgers, battleUnitId);
}

/**
 * R-INT-01 #5: `battleUnitId`の耐えのうち、`ledgers`の未精算分が予約している回数（効果
 * インスタンスごと）。台帳はユニットごとに1件なので、他のユニットの記録は走査しない。
 *
 * 精算と同じく使用1回のエントリ単位で数え、同じエントリが複数の台帳にあっても1回とする。
 * 同じ効果インスタンスでも別々に使ったエントリはそれぞれ1回と数える。
 */
function reservedDeathSurvivalsIn(
  ledgers: Iterable<AttackDeathSurvivalLedger>,
  battleUnitId: BattleUnitId,
): ReadonlyMap<EffectInstanceId, number> {
  const entries = new Set<AttackDeathSurvivalEntry>();
  for (const ledger of ledgers) {
    const entry = ledger.get(battleUnitId);
    if (entry?.state === "PENDING") {
      entries.add(entry);
    }
  }
  const reserved = new Map<EffectInstanceId, number>();
  for (const entry of entries) {
    const id = entry.selection.effectInstanceId;
    reserved.set(id, (reserved.get(id) ?? 0) + 1);
  }
  return reserved;
}

function effectOf(
  units: readonly BattleUnit[],
  key: { readonly battleUnitId: BattleUnitId; readonly effectInstanceId: EffectInstanceId },
): AppliedEffect {
  const effect = units
    .find((unit) => unit.battleUnitId === key.battleUnitId)
    ?.appliedEffects.find((candidate) => candidate.effectInstanceId === key.effectInstanceId);
  if (effect === undefined) {
    throw new Error(`consumption planned for a missing effect ${instanceKeyOf(key)}`);
  }
  return effect;
}

/**
 * R-EFF-07: 失効させずに残す消費。`consumption.scope: ACTION`は攻撃ではなく行動の完了で
 * 失効させる（`action-completion.ts`）。行動外の攻撃（ターン開始時のPS等）は待つ行動が
 * 無いため、攻撃単位と同じく攻撃の終了で失効させる。
 */
function waitsForActionCompletion(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  seed: ExpirationSeed,
): boolean {
  if (context.actionId === undefined) {
    return false;
  }
  const effect = units
    .find((unit) => unit.battleUnitId === seed.battleUnitId)
    ?.appliedEffects.find((candidate) => candidate.effectInstanceId === seed.effectInstanceId);
  return effect?.duration.definition.consumption?.scope === "ACTION";
}

/**
 * R-EFF-07: 消費対象に決めた1インスタンスを1回消費する。先行stepのPS/Memory連鎖が対象を
 * 解除・失効させている場合があるため、最新の`units`に対して再評価し、既に消えていれば
 * 何もしない。使い切ったインスタンスは`exhausted`で返し、失効の時点は呼び出し側が決める。
 */
function* consumeInstanceSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  planned: ConsumptionChange,
  parentEventId: DomainEventId,
  attackDamageType?: DamageType,
  /** 消費が確定し、通知する前に呼ぶ。通知中の連鎖へ見せる記録をここで更新する。 */
  onConsumed?: () => void,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  {
    readonly units: readonly BattleUnit[];
    readonly lastEventId: DomainEventId;
    readonly exhausted?: ExpirationSeed;
  },
  readonly BattleUnit[] | undefined
> {
  const applied = consumeEffectDurations(
    units,
    planned.battleUnitId,
    planned.kind,
    planned.effectInstanceId,
    attackDamageType,
  );
  const change = applied.changes[0];
  if (change === undefined) {
    return { units, lastEventId: parentEventId };
  }
  onConsumed?.();
  const eventContext = eventContextOf(context);
  const eventsStart = eventContext.recorder.getNotifications().length;
  const lastEventId = emitEffectConsumptionChangedEvents(
    eventContext,
    applied.units,
    [change],
    parentEventId,
  );
  const injected = yield {
    events: eventContext.recorder.getNotifications().slice(eventsStart),
    units: applied.units,
  };
  return {
    units: injected ?? applied.units,
    lastEventId,
    ...(change.after === 0
      ? {
          exhausted: {
            battleUnitId: change.battleUnitId,
            effectInstanceId: change.effectInstanceId,
            reason: "CONSUMPTION" as const,
          },
        }
      : {}),
  };
}

/** R-DMG-10: 元の攻撃と追撃を合わせて1回と数える、攻撃側の与ダメージ補正か。 */
function isNextAttackOutgoingModifier(
  units: readonly BattleUnit[],
  key: { readonly battleUnitId: BattleUnitId; readonly effectInstanceId: EffectInstanceId },
): boolean {
  const effect = units
    .find((unit) => unit.battleUnitId === key.battleUnitId)
    ?.appliedEffects.find((candidate) => candidate.effectInstanceId === key.effectInstanceId);
  return (
    effect?.damageModifier?.direction === "OUTGOING" &&
    effect.duration.definition.consumption?.kind === "NEXT_OUTGOING_ATTACK"
  );
}

/**
 * R-FUP-01: 捕捉した追撃をこれから解決できるか。元の攻撃が1発も命中しなかった場合と、使用者が
 * 戦闘不能の場合（R-SKL-01）は追撃を行わない。
 */
export function canResolveFollowUps(
  context: EffectActionGroupContext,
  capture: FollowUpAttackCapture,
  units: readonly BattleUnit[],
): boolean {
  const actor = units.find((unit) => unit.battleUnitId === context.actorUnitId);
  return capture.riders.size > 0 && capture.anyApplied && actor !== undefined && !isDefeated(actor);
}

/**
 * R-EFF-07「STATUS_BLOCKED」: 状態異常の付与を免疫で防いだ直後の消費。免疫で消費するのは
 * 実際に防いだ`blockingEffectInstanceId`だけで、防いでいない別の免疫は消費しない。免疫では
 * ない効果は従来どおり消費する。
 */
export function* consumeStatusBlockedSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  ownerUnitId: BattleUnitId,
  blockingEffectInstanceId: EffectInstanceId,
  parentEventId: DomainEventId,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  { readonly units: readonly BattleUnit[]; readonly lastEventId: DomainEventId },
  readonly BattleUnit[] | undefined
> {
  const planned = consumeEffectDurations(units, ownerUnitId, "STATUS_BLOCKED").changes.filter(
    (change) => {
      if (change.effectInstanceId === blockingEffectInstanceId) {
        return true;
      }
      const effect = effectOf(units, change);
      return effect.immunity === undefined && !isHiddenFromSkillUse(effect, context.skillUseId);
    },
  );
  let workingUnits = units;
  let lastEventId = parentEventId;
  const seeds: ExpirationSeed[] = [];
  for (const change of planned) {
    const consumed = yield* consumeInstanceSteps(context, workingUnits, change, lastEventId);
    workingUnits = consumed.units;
    lastEventId = consumed.lastEventId;
    if (consumed.exhausted !== undefined) {
      seeds.push(consumed.exhausted);
    }
  }
  if (seeds.length === 0) {
    return { units: workingUnits, lastEventId };
  }
  return yield* expireEffectsSteps(
    eventContextOf(context),
    workingUnits,
    seeds,
    context.definitions.effectActions,
    lastEventId,
  );
}

/**
 * R-EFF-07: `damage-application-service.ts`（`combat/`）が`effects/`へ直接依存できない
 * （Domain層のmodule境界、`onFactEventForPassiveChain`と同じ理由）ため、
 * `DamageEventContext.consumeEffectDuration`/`finalizeConsumedEffectDurations`として
 * 注入する一対のクロージャを組み立てる。{@link DEFERRED_EXPIRY_CONSUMPTION_KINDS}に
 * 属するkindは、同じ攻撃（`attackScope`）の中で各インスタンスを1回だけ消費し、0になった
 * インスタンスは即座には失効させず`attackScope.pendingExpirySeeds`へ貯める。
 * `finalizeConsumedEffectDurations`がそれをまとめて失効させる。呼び出し側は攻撃の最後の
 * 適用でだけ`finalizeConsumedEffectDurations`を渡す。
 *
 * `followUp`は追撃（R-FUP-01）の解決で渡す。追撃はライダーごとに別の攻撃なので使い切った効果を
 * その追撃の終わりで失効させるが、攻撃側の与ダメージ補正だけは元の攻撃と全ての追撃を合わせて
 * 1回と数え（R-DMG-10）、失効を`heldAttackConsumptions`へ預ける。
 */
export function buildConsumeEffectDurationHooks(
  context: EffectActionGroupContext,
  initialAttackScope: AttackConsumptionScope = createAttackConsumptionScope(),
  { followUp = false }: { readonly followUp?: boolean } = {},
): {
  readonly consumeEffectDuration: NonNullable<DamageEventContext["consumeEffectDuration"]>;
  readonly finalizeConsumedEffectDurations: NonNullable<
    DamageEventContext["finalizeConsumedEffectDurations"]
  >;
  readonly beginNextAttack: NonNullable<DamageEventContext["beginNextAttack"]>;
} {
  let attackScope = initialAttackScope;
  // 失効はステップを`yield`する`expireEffectsSteps`へ委譲し、通知（またはyield）の粒度は
  // `damage-application-service.ts`の`driveRemovalSteps`が決める。
  // `onFactEventForPassiveChain`をこの`eventContext`へ渡すと、そのstep通知とDAMAGE側の
  // step駆動が二重になるため渡さない。
  const eventContext = eventContextOf(context);

  const consumeEffectDuration: NonNullable<DamageEventContext["consumeEffectDuration"]> =
    function* (ownerUnitId, kind, units, callParentEventId, effectInstanceId, attackDamageType) {
      // 消費対象の「決定」と「適用」を分ける。`consumeEffectDurations`は一致する全
      // インスタンスを一括で減算した`units`を返すため、それを起点にしてイベントだけ
      // 1件ずつ発行すると、最初の`EffectConsumptionChanged`を観測するPS/Memoryが
      // 未発行分まで減算済みの状態を見てしまう（state変更がstep単位になっていない）。
      // ここでは対象インスタンスの決定にだけ使い、実際の減算・イベント発行・`yield`は
      // 最新の`workingUnits`へ1インスタンスずつ行う（`consumeEffectDurations`の第4引数で
      // 対象を1件へ限定できる — R-HIT-04のNヒット回避自己消費と同じ機構）。
      const planned = consumeEffectDurations(
        units,
        ownerUnitId,
        kind,
        effectInstanceId,
        attackDamageType,
      );
      // 別のスキル使用に結びついた効果（`countTriggerSkillUse`）は、このスキル使用の攻撃では
      // 合成に現れない（R-DMG-04）ため、消費もしない。
      const visibleChanges = planned.changes.filter(
        (change) => !isHiddenFromSkillUse(effectOf(units, change), context.skillUseId),
      );
      if (visibleChanges.length === 0) {
        return { units, lastEventId: callParentEventId };
      }
      const perAttack = DEFERRED_EXPIRY_CONSUMPTION_KINDS.has(kind);
      let workingUnits = units;
      let lastEventId = callParentEventId;
      const seeds: ExpirationSeed[] = [];
      for (const plannedChange of visibleChanges) {
        // 多段ヒットの2ヒット目以降・2体目以降の対象は、同じ攻撃の続きであり新たな1回ではない。
        const attackKey = instanceKeyOf(plannedChange);
        if (
          perAttack &&
          (attackScope.consumedInstanceKeys.has(attackKey) ||
            (followUp && context.consumedOutgoingModifierKeys?.has(attackKey) === true))
        ) {
          continue;
        }
        const isOutgoingModifier = isNextAttackOutgoingModifier(workingUnits, plannedChange);
        const consumed = yield* consumeInstanceSteps(
          context,
          workingUnits,
          plannedChange,
          lastEventId,
          attackDamageType,
          () => {
            if (perAttack) {
              attackScope.consumedInstanceKeys.add(attackKey);
              if (isOutgoingModifier) {
                context.consumedOutgoingModifierKeys?.add(attackKey);
              }
            }
          },
        );
        workingUnits = consumed.units;
        lastEventId = consumed.lastEventId;
        if (consumed.exhausted !== undefined) {
          seeds.push(consumed.exhausted);
        }
      }
      if (seeds.length === 0) {
        return { units: workingUnits, lastEventId };
      }
      if (perAttack) {
        attackScope.pendingExpirySeeds.push(
          ...seeds.filter((seed) => !waitsForActionCompletion(context, workingUnits, seed)),
        );
        return { units: workingUnits, lastEventId };
      }
      const expiry = yield* expireEffectsSteps(
        eventContext,
        workingUnits,
        seeds,
        context.definitions.effectActions,
        lastEventId,
      );
      return { units: expiry.units, lastEventId: expiry.lastEventId };
    };

  // 攻撃の終了。失効を待つインスタンスのうち、まだ終わっていない同じstepの攻撃も消費して
  // いるもの（その攻撃の残りの適用でも効く）は、その攻撃へ失効を引き継ぐ。
  const finalizeConsumedEffectDurations: NonNullable<
    DamageEventContext["finalizeConsumedEffectDurations"]
  > = function* (units, parentEventId) {
    const scope = attackScope;
    scope.finished = true;
    const pending = scope.pendingExpirySeeds.splice(0, scope.pendingExpirySeeds.length);
    const seeds: ExpirationSeed[] = [];
    for (const seed of pending) {
      const heir = scope.siblings.find(
        (sibling) =>
          sibling !== scope &&
          !sibling.finished &&
          sibling.consumedInstanceKeys.has(instanceKeyOf(seed)),
      );
      if (heir === undefined) {
        seeds.push(seed);
      } else {
        heir.pendingExpirySeeds.push(seed);
      }
    }
    if (seeds.length === 0) {
      return { units, lastEventId: parentEventId };
    }
    // R-EFF-07＋R-SUB-02: スキル使用の中では、使い切った効果をDAMAGE区間の終わり（最後の
    // DAMAGEと保留した追加ヒットの解決後、追撃の前）まで残し、同じスキル使用の後続のDAMAGE・
    // 追加ヒットにも効かせる（残数0のため後続のDAMAGEでは消費しない）。
    const expiring: ExpirationSeed[] = [];
    for (const seed of seeds) {
      if (
        context.heldAttackConsumptions !== undefined &&
        (!followUp || isNextAttackOutgoingModifier(units, seed))
      ) {
        context.heldAttackConsumptions.push(seed);
      } else {
        expiring.push(seed);
      }
    }
    if (expiring.length === 0) {
      return { units, lastEventId: parentEventId };
    }
    const expiry = yield* expireEffectsSteps(
      eventContext,
      units,
      expiring,
      context.definitions.effectActions,
      parentEventId,
    );
    return { units: expiry.units, lastEventId: expiry.lastEventId };
  };

  // 前の攻撃の遅延失効は呼び出し側が`finalizeConsumedEffectDurations`で確定済み。
  const beginNextAttack = (): void => {
    attackScope = createAttackConsumptionScope();
  };

  return { consumeEffectDuration, finalizeConsumedEffectDurations, beginNextAttack };
}

/**
 * R-SUB-02＋R-EFF-07: サブユニット追加ヒットの解決まで待たせていた、元攻撃が消費して0にした
 * 効果を失効させる（DAMAGE区間の終わり、追加ヒットを解決した後。中断時も同じ）。
 *
 * これから追撃を解決するなら、追撃にも効く攻撃側の与ダメージ補正（R-DMG-10）は残す。残した分は
 * 追撃の後にもう一度呼んで失効させる。
 */
export function* expireHeldAttackConsumptionsSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  parentEventId: DomainEventId,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  { readonly units: readonly BattleUnit[]; readonly lastEventId: DomainEventId },
  readonly BattleUnit[] | undefined
> {
  const capture = context.followUpAttackCapture;
  const awaitsFollowUps =
    capture !== undefined && !capture.resolved && canResolveFollowUps(context, capture, units);
  const seeds: ExpirationSeed[] = [];
  const kept: ExpirationSeed[] = [];
  for (const seed of context.heldAttackConsumptions?.splice(0) ?? []) {
    (awaitsFollowUps && isNextAttackOutgoingModifier(units, seed) ? kept : seeds).push(seed);
  }
  context.heldAttackConsumptions?.push(...kept);
  if (seeds.length === 0) {
    return { units, lastEventId: parentEventId };
  }
  return yield* expireEffectsSteps(
    eventContextOf(context),
    units,
    seeds,
    context.definitions.effectActions,
    parentEventId,
  );
}
