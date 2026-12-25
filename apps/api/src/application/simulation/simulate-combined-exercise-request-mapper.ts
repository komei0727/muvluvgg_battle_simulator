import { toFormationInput } from "./simulate-battle-request-mapper.js";
import type { LogLevel } from "./simulate-battle-command.js";
import type { SimulateCombinedExerciseCommand } from "./simulate-combined-exercise-command.js";
import type { CombinedExerciseRequestBody } from "../contracts/request.js";
import type { EncounterId } from "../../domain/catalog/definitions/catalog-ids.js";

/** `10_API設計.md`「SimulationOptions」: 他のモードと同じく、省略時は`SUMMARY`。 */
const DEFAULT_LOG_LEVEL = "SUMMARY";

/**
 * `10_API設計.md`「Inbound Adapterでの変換」の複合戦術演習版。固定編成のIDは形を検査せずに渡し、
 * 登録の有無は事前検証の`DEFINITION_NOT_FOUND`（R-CEX-01 #7）へ委ねる。
 */
export function toSimulateCombinedExerciseCommand(
  body: CombinedExerciseRequestBody,
): SimulateCombinedExerciseCommand {
  return {
    allyFormations: body.allyFormations.map(toFormationInput),
    encounterId: body.encounterId as EncounterId,
    logLevel: (body.options?.logLevel ?? DEFAULT_LOG_LEVEL) as LogLevel,
  };
}
