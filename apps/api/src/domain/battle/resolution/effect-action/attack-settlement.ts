import type { ChainNotification } from "../../events/marker-reduction-notice.js";
import { settleAttackDeathSurvivalsSteps } from "../../combat/damage-hit-point-application.js";
import { canSubUnitAdditionOccur } from "../../combat/sub-unit-additional-damage.js";
import type { AttackDeathSurvivalEntry } from "../../combat/defensive-intervention-policy.js";
import type { DamageEventContext } from "../../combat/damage-event-context.js";
import {
  OUTSIDE_ATTACK,
  type DamageExecutionRecord,
} from "../../combat/damage-execution-record.js";
import { applyOneHealSteps } from "../heal-application-service.js";
import { requireUnit } from "../action-resolution-shared.js";
import { recordUnitAttacked } from "../unit-attacked-recorder.js";
import { isDefeated, type BattleUnit } from "../../model/battle-unit.js";
import type { EffectActionDefinitionId } from "../../../catalog/definitions/catalog-ids.js";
import type { FormulaDefinition } from "../../../catalog/definitions/formula-definition.js";
import type { DomainEventId } from "../../../shared/event-ids.js";
import type { BattleUnitId } from "../../../shared/ids.js";
import {
  eventContextOf,
  requireSkillDefinitionId,
  type AttackConsumptionScope,
  type EffectActionGroupContext,
} from "./effect-action-group-context.js";
import { buildConsumeEffectDurationHooks } from "./effect-duration-consumption.js";

/**
 * R-ATM-03＋R-INT-01 #5: DAMAGE参照1回ごとの致死耐えの精算と、攻撃の完了の共通手順。
 *
 * 精算の時点は、その参照の最後のヒット（保留した追加ヒットを含む）と派生処理が終わるか、残りが
 * 起こらないと決まった時である。別の攻撃に追加ヒットが残っていても待たない。攻撃は、全参照の
 * 精算と相乗りした追撃が終わり次第、次のヒットへ進む前に記録する。
 */

/**
 * `combat/`が`lifecycle/`・`effects/`・Catalogの`effectActions`マップへ到達できない
 * （Domain層のmodule境界）ため、DAMAGE解決の途中で必要になる処理を
 * `DamageEventContext`のhookとして注入する。`applyOneHealSteps`/`grantEffect`が
 * `yield`する連鎖境界（`{ units }`）を、`combat/`側の除去ステップ規約
 * （`{ events, units }`）へ変換して中継する形をどちらも共有する。
 */
export type DamageHookSteps = Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  { readonly units: readonly BattleUnit[]; readonly lastEventId: DomainEventId },
  readonly BattleUnit[] | undefined
>;

/**
 * R-INT-01 #5（`APPLY_DEATH_SURVIVAL.healAfterSurvival`、DMG-006）: `healTiming`で
 * 指定された時点の状態で回復式を評価し、R-HEAL-01の手順（`applyOneHealSteps`）で
 * 回復する。回復元・回復対象はどちらも
 * 耐えたユニット自身であり（R-INT-01は付与者の回復量補正を規定しない）、R-HEAL-02の
 * HealingModifier・overheal破棄・R-HEAL-04の回復リンク転送は通常の回復とまったく同じ
 * 経路をたどる。
 */
export function* applyDeathSurvivalHealSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActionDefinitionId: EffectActionDefinitionId,
  formula: FormulaDefinition,
  parentEventId: DomainEventId,
): DamageHookSteps {
  let working = units;
  const survivor = requireUnit(working, targetUnitId);
  const healGen = applyOneHealSteps(
    { effectActionDefinitionId, formula },
    survivor,
    survivor,
    working,
    {
      ...eventContextOf(context),
      parentEventId,
      sourceUnitId: targetUnitId,
      effectActions: context.definitions.effectActions,
      ...(context.damageResults !== undefined ? { damageResults: context.damageResults } : {}),
      ...(context.triggerSkillUseId !== undefined
        ? { triggerSkillUseId: context.triggerSkillUseId }
        : {}),
      ...(context.onFactEventForPassiveChain !== undefined
        ? { onFactEventForPassiveChain: context.onFactEventForPassiveChain }
        : {}),
    },
    parentEventId,
  );
  let eventsStart = context.recorder.getNotifications().length;
  let healStep = healGen.next();
  while (!healStep.done) {
    const injected = yield {
      events: context.recorder.getNotifications().slice(eventsStart),
      units: healStep.value.units,
    };
    eventsStart = context.recorder.getNotifications().length;
    working = injected ?? healStep.value.units;
    healStep = healGen.next(working);
  }
  const healResult = healStep.value;
  return {
    units: healResult?.units ?? working,
    lastEventId: healResult?.lastEventId ?? parentEventId,
  };
}

/** `scope`の追加ヒットがまだ残っているか。使用者が倒れていれば中断の手順に任せる。 */
function hasRemainingAdditions(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  scope: AttackConsumptionScope,
): boolean {
  const pending = context.subUnitAdditions?.pending;
  const owner = units.find((unit) => unit.battleUnitId === context.actorUnitId);
  if (pending === undefined || owner === undefined) {
    return false;
  }
  return [...pending].some(([targetUnitId, entries]) => {
    const target = units.find((unit) => unit.battleUnitId === targetUnitId);
    return entries.some(
      (entry) =>
        entry.origin === scope &&
        (isDefeated(owner) || canSubUnitAdditionOccur(owner, target, entry)),
    );
  });
}

/**
 * 起こらないと決まった`scope`の追加ヒットを捨てる。精算を終えた参照の台帳へ後から耐えを
 * 書き足すと、その使用が精算されずに残るためである。
 */
function discardAdditionsOf(
  context: EffectActionGroupContext,
  scope: AttackConsumptionScope,
): void {
  const pending = context.subUnitAdditions?.pending;
  for (const [targetUnitId, entries] of pending ?? []) {
    const remaining = entries.filter((entry) => entry.origin !== scope);
    entries.splice(0, entries.length, ...remaining);
    if (remaining.length === 0) {
      pending?.delete(targetUnitId);
    }
  }
}

/**
 * 本体のヒットを終えた参照の精算を、追加ヒットの解決まで待たせる。中断した場合は、先に耐えを
 * 使って待っている参照を追い越さないよう、残りの有無によらず中断の手順まで待たせる。
 */
export function holdAttackScope(
  context: EffectActionGroupContext,
  scope: AttackConsumptionScope,
  units: readonly BattleUnit[],
  interrupted: boolean,
): boolean {
  const held = context.heldAttackScopes;
  if (held === undefined || (!interrupted && !hasRemainingAdditions(context, units, scope))) {
    discardAdditionsOf(context, scope);
    return false;
  }
  if (!held.includes(scope)) {
    held.push(scope);
  }
  return true;
}

/** 致死耐えの使用を、渡された順に1回ずつ精算する。精算済みの使用は飛ばす。 */
export function* settleDeathSurvivalUsesSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  uses: Iterable<readonly [BattleUnitId, AttackDeathSurvivalEntry]>,
  parentEventId: DomainEventId,
): DamageHookSteps {
  const { consumeEffectDuration } = buildConsumeEffectDurationHooks(context);
  const damageContext: DamageEventContext = {
    ...eventContextOf(context),
    parentEventId,
    skillDefinitionId: requireSkillDefinitionId(context),
    attackStartHitPoints: OUTSIDE_ATTACK,
    consumeEffectDuration,
    applyDeathSurvivalHeal: (
      targetUnitId,
      effectActionDefinitionId,
      formula,
      unitsForHeal,
      healParentEventId,
    ) =>
      applyDeathSurvivalHealSteps(
        context,
        unitsForHeal,
        targetUnitId,
        effectActionDefinitionId,
        formula,
        healParentEventId,
      ),
  };
  const working = new Map(units.map((unit) => [unit.battleUnitId, unit]));
  const lastEventId = yield* settleAttackDeathSurvivalsSteps(
    damageContext,
    working,
    uses,
    parentEventId,
  );
  return { units: units.map((unit) => working.get(unit.battleUnitId) ?? unit), lastEventId };
}

/**
 * 待っている参照のうち、追加ヒットがもう残っていないものを1つずつ精算し、そのつど終わった攻撃を
 * 記録する。`resolving`は追加ヒットを解決している最中の参照で、まだ終わっていないため除く。
 */
export function* settleReadyAttacksSteps(
  context: EffectActionGroupContext,
  initialUnits: readonly BattleUnit[],
  parentEventId: DomainEventId,
  resolving?: DamageExecutionRecord,
): DamageHookSteps {
  const held = context.heldAttackScopes ?? [];
  let units = initialUnits;
  let lastEventId = parentEventId;
  for (;;) {
    const ready = held.find(
      (scope) => scope !== resolving && !hasRemainingAdditions(context, units, scope),
    );
    if (ready === undefined) {
      return { units, lastEventId };
    }
    discardAdditionsOf(context, ready);
    const settled = yield* settleDeathSurvivalUsesSteps(
      context,
      units,
      ready.deathSurvivals,
      lastEventId,
    );
    units = settled.units;
    lastEventId = settled.lastEventId;
    held.splice(held.indexOf(ready), 1);
    const completed = context.attackExecutions?.completeAwaiting() ?? [];
    for (const event of recordUnitAttacked(completed, context, lastEventId)) {
      units = (yield { events: [event], units }) ?? units;
    }
  }
}

/** R-SKL-01: 中断時に、実際に耐えた未精算の使用だけを、攻撃をまたいで使用順に精算する。 */
export function* settleInterruptedAttacksSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  parentEventId: DomainEventId,
): DamageHookSteps {
  const held = context.heldAttackScopes ?? [];
  const uses = held
    .flatMap((scope) => [...scope.deathSurvivals])
    .sort(([, left], [, right]) => left.usedOrder - right.usedOrder);
  const settled = yield* settleDeathSurvivalUsesSteps(context, units, uses, parentEventId);
  held.splice(0);
  return settled;
}
