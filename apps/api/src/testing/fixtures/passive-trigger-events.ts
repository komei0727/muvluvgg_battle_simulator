import { NO_TRIGGER_SKILL_USE } from "../../domain/battle/targeting/trigger-primary-target.js";
import type { PassiveCandidate } from "../../domain/battle/triggering/passive-candidate.js";
import type {
  RecordedTriggerEvent,
  TriggerCandidateEvent,
} from "../../domain/battle/triggering/trigger-event.js";
import { createDomainEventId } from "../../domain/shared/event-ids.js";

/** 記録器を通さずに、発動連鎖へ渡せる契機を作る。 */
export function recordedTrigger(event: TriggerCandidateEvent): RecordedTriggerEvent {
  return { eventId: createDomainEventId("B_FIXTURE:trigger"), sequence: 1, ...event };
}

/** 契機のスキル使用を参照しない候補の、実績と必要情報。 */
export const WITHOUT_TRIGGER_SKILL_USE: Pick<PassiveCandidate, "triggerSkillUse" | "contextNeeds"> =
  { triggerSkillUse: NO_TRIGGER_SKILL_USE, contextNeeds: new Set() };
