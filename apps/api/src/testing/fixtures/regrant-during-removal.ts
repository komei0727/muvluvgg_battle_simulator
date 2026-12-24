import { applyMarker } from "../../domain/battle/effects/marker-apply-service.js";
import type { reduceMarkerStackSteps } from "../../domain/battle/effects/marker-removal-service.js";

/** 解除の途中で同じマーカーを付与し直される対象のユニット定義ID。 */
export const REGRANTING_TARGET = "UNIT_LOG_REGRANTING_TARGET";

type ReduceMarkerStackSteps = typeof reduceMarkerStackSteps;

/**
 * 解除の途中に別のPSが同じマーカーを付与し直した状況を作る。
 *
 * 効果処理中のPSは検出だけで、発動は効果処理の後になる（R-ATM-01）。戦闘の入力だけでは
 * この状況を起こせないため、除去を1件記録した直後の盤面へ実際の付与処理を挟む。
 * `REGRANTING_TARGET`以外が対象の解除には何もしない。
 */
export function withRegrantDuringRemoval(original: ReduceMarkerStackSteps): ReduceMarkerStackSteps {
  return function* (context, units, targetUnitId, markerId, ...rest) {
    const target = units.find((unit) => unit.battleUnitId === targetUnitId);
    const regrants = target !== undefined && String(target.unitDefinitionId) === REGRANTING_TARGET;
    const steps = original(context, units, targetUnitId, markerId, ...rest);
    let step = steps.next();
    while (!step.done) {
      const { events, units: removed } = step.value;
      const settled = (yield step.value) ?? removed;
      const removal = regrants
        ? events.find((event) => event.eventType === "MarkerRemoved")
        : undefined;
      step = steps.next(
        removal === undefined
          ? settled
          : applyMarker(
              context,
              settled,
              {
                markerId,
                sourceUnitId: targetUnitId,
                targetUnitId,
                stackPolicy: "ADD",
                stackMax: null,
                durationDefinition: { dispellable: true, linkedEffectGroupId: null },
              },
              removal.eventId,
            ).units,
      );
    }
    return step.value;
  };
}
