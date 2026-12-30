import {
  buildInitialDurationState,
  effectKindKeyFromDefinitionId,
  type AppliedEffect,
} from "../../domain/battle/model/applied-effect.js";
import { createEffectActionDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createEffectInstanceId } from "../../domain/shared/event-ids.js";
import { createBattleUnitId } from "../../domain/shared/ids.js";

export const ATTRACTION_ACTION_ID = "ACT_TEST_ATTRACTION";

/** `holderId`が自身へ付けた、残り`remaining`回の誘引（R-TGT-14）。 */
export function attractionEffect(holderId: string, remaining = 2): AppliedEffect {
  const definitionId = createEffectActionDefinitionId(ATTRACTION_ACTION_ID);
  const holder = createBattleUnitId(holderId);
  return {
    effectInstanceId: createEffectInstanceId(`attraction-${holderId}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: holder,
    targetUnitId: holder,
    magnitude: 0,
    categories: ["BUFF"],
    statusKind: "ATTRACTION",
    duration: {
      ...buildInitialDurationState(
        {
          dispellable: true,
          linkedEffectGroupId: null,
          consumption: { kind: "ATTRACTED_SKILL", maxCount: 2 },
        },
        { turnNumber: 1 },
      ),
      consumptionRemaining: remaining,
    },
    appliedTurnNumber: 1,
  };
}

/** 自身に付けたステルス（R-TGT-08）。 */
export function selfStealthEffect(holderId: string): AppliedEffect {
  const definitionId = createEffectActionDefinitionId("ACT_TEST_SELF_STEALTH");
  const holder = createBattleUnitId(holderId);
  return {
    effectInstanceId: createEffectInstanceId(`stealth-${holderId}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: holder,
    targetUnitId: holder,
    magnitude: 0,
    categories: ["BUFF"],
    statusKind: "STEALTH",
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}
