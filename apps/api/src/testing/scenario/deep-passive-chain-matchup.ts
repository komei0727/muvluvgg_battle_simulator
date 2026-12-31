import type {
  FormationInput,
  GearInput,
} from "../../application/simulation/simulate-battle-command.js";
import {
  createMemoryDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";

type SlotInput = FormationInput["slots"][number];

const gears = (...stats: readonly GearInput["stat"][]): readonly GearInput[] =>
  stats.flatMap((stat) =>
    Array.from({ length: 3 }, (): GearInput => ({ stat, tier: "III", grade: "S" })),
  );

const TANK_GEARS = gears("MAXIMUM_HP", "DEFENSE", "ACTION_SPEED");
const SUPPORT_GEARS = gears("ACTION_SPEED", "MAXIMUM_HP", "DEFENSE");
const CONTROL_GEARS = gears("ACTION_SPEED", "CRITICAL_RATE", "CRITICAL_DAMAGE_BONUS");
const ATTACKER_GEARS = gears("CRITICAL_RATE", "CRITICAL_DAMAGE_BONUS", "ATTACK");

const slot = (
  unitDefinitionId: string,
  column: SlotInput["position"]["column"],
  row: SlotInput["position"]["row"],
  unitGears: readonly GearInput[],
): SlotInput => ({
  unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
  position: { column, row },
  enhancement: { level: 400, gears: unitGears },
});

const formation = (slots: readonly SlotInput[]): FormationInput => ({
  slots,
  memoryDefinitionIds: [
    "MEM_OJOSAMA_MANNERS",
    "MEM_STRANGERS",
    "MEM_FATHERS_AND_MY_WISH",
    "MEM_ELOPEMENT_FULL_THROTTLE",
    "MEM_PEACEFUL_DAYS",
    "MEM_GIDDY_CIRCUMSTANCES",
  ].map((id) => createMemoryDefinitionId(id)),
  enhancement: {
    academyLevels: {
      attributes: {
        AGGRESSIVE: 120,
        CLEVER: 30,
        COMICAL: 30,
        CUTE: 120,
        SHY: 120,
        SMART: 120,
      },
      unitTypes: { AGILE: 120, ENERGY: 120, PHYSICAL: 120 },
    },
  },
});

/**
 * 1編成内にユニット・メモリーの重複が無い対戦のうち、PS連鎖が最も深くなる既知の対戦。
 * 先制攻撃・反撃・かばう・デバフ解除・HP低下への反応が1本につながり、`seed`の`runIndex` 1で、
 * 1ターン目の開始時に8件の別々のPSが入れ子になる（最後の発動イベントの発動機会を含めて
 * 深さ9）。`runIndex` 0は深さ7。重複を許す通常戦闘ではさらに深くなるため、実行ガード
 * `maxPassiveDepth`の上限はこの値ではなく構造上の最大から決める。
 */
export const DEEP_PASSIVE_CHAIN_MATCHUP = {
  seed: "env-br2-unit-s",
  runIndices: [0, 1],
  ally: formation([
    slot("UNIT_EVIE_ECO", 1, "FRONT", TANK_GEARS),
    slot("UNIT_URUU_SUMMER", 0, "FRONT", CONTROL_GEARS),
    slot("UNIT_HIIRO_FREEWOLF", 2, "FRONT", ATTACKER_GEARS),
    slot("UNIT_LILY_SINGER", 1, "REAR", SUPPORT_GEARS),
    slot("UNIT_LAYLA_ENTREPRENEUR", 2, "REAR", CONTROL_GEARS),
  ]),
  enemy: formation([
    slot("UNIT_EVIE_ECO", 1, "FRONT", TANK_GEARS),
    slot("UNIT_ROSIE_ARTIST", 0, "FRONT", ATTACKER_GEARS),
    slot("UNIT_HIIRO_FREEWOLF", 2, "FRONT", ATTACKER_GEARS),
    slot("UNIT_LILYA_SAINT", 1, "REAR", SUPPORT_GEARS),
    slot("UNIT_LAYLA_ENTREPRENEUR", 2, "REAR", CONTROL_GEARS),
  ]),
} as const;
