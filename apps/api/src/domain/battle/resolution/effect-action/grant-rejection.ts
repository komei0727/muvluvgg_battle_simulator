import type { ChainNotification } from "../../events/marker-reduction-notice.js";
import {
  rejectEffectApplication,
  type ImmunityBlock,
} from "../../effects/effect-immunity-service.js";
import type { BattleUnit } from "../../model/battle-unit.js";
import type { DomainEventId } from "../../../shared/event-ids.js";
import type { BattleUnitId } from "../../../shared/ids.js";
import type { Side } from "../../../shared/side.js";
import { eventContextOf, type EffectActionGroupContext } from "./effect-action-group-context.js";
import { consumeStatusBlockedSteps } from "./effect-duration-consumption.js";

/**
 * R-EFF-03・R-EFF-07: 免疫が防いだ付与を拒否として記録し、防いだのが状態異常なら続けて
 * `STATUS_BLOCKED`を消費する。拒否の通知を消費より先に渡すため、拒否を契機にした連鎖は
 * 消費前の状態を見る。
 */
export function* rejectGrantSteps(
  context: EffectActionGroupContext,
  units: readonly BattleUnit[],
  block: ImmunityBlock,
  grant: {
    readonly sourceUnitId?: BattleUnitId;
    readonly sourceSide?: Side;
    readonly targetUnitId: BattleUnitId;
  },
  parentEventId: DomainEventId,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  { readonly units: readonly BattleUnit[]; readonly lastEventId: DomainEventId },
  readonly BattleUnit[] | undefined
> {
  const eventsStart = context.recorder.getNotifications().length;
  const rejection = rejectEffectApplication(
    eventContextOf(context),
    units,
    { ...grant, block },
    parentEventId,
  );
  const injected = yield {
    events: context.recorder.getNotifications().slice(eventsStart),
    units: rejection.units,
  };
  const after = injected ?? rejection.units;
  if (!block.categories.includes("STATUS")) {
    return { units: after, lastEventId: rejection.lastEventId };
  }
  return yield* consumeStatusBlockedSteps(
    context,
    after,
    grant.targetUnitId,
    block.blockingEffect.effectInstanceId,
    rejection.lastEventId,
  );
}
