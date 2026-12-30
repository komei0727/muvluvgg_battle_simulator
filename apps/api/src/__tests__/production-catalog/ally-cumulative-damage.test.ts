import { describe, expect, it } from "vitest";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { markerHoldingsOf } from "../../domain/battle/model/marker-holdings.js";
import {
  createMarkerId,
  createSkillDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { observeLifecycleDamageProbe } from "../../testing/production-unit/damage-probe.js";
import {
  activatedPassiveSkillIds,
  openPassiveChain,
} from "../../testing/production-unit/passive-activation.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  productionBoard,
  type BoardUnitSpec,
  type ProductionBoard,
} from "../../testing/production-unit/skill-behaviour.js";

/**
 * 「味方が累計で最大HP×X%のダメージを受けるたびに発動」するPSの数え方（Q-CAT-EFF-21）。
 *
 * 累計はダメージを受けた味方ごとに分け、その味方の最大HPで測る。実`catalog/`の定義を
 * 実ダメージpipelineへ通して確かめる。
 */

interface AllyCumulativePassive {
  readonly unitDefinitionId: string;
  readonly skillDefinitionId: string;
  /** 最大HP10000の味方が、ちょうど閾値に届くダメージ。 */
  readonly threshold: number;
  /** 累計の対象になる味方が持つマーカー。 */
  readonly marker?: string;
  readonly subjectState: Partial<BattleUnit>;
}

const NANAE: AllyCumulativePassive = {
  unitDefinitionId: "UNIT_NANAE_SOVEREIGN",
  skillDefinitionId: "SKL_NANAE_SOVEREIGN_PS3",
  threshold: 2000,
  // 自身のHPが50%未満のときだけ発動する。
  subjectState: { currentHp: 4000 },
};
const ANIS: AllyCumulativePassive = {
  unitDefinitionId: "UNIT_ANIS_SWEETDEVIL",
  skillDefinitionId: "SKL_ANIS_SWEETDEVIL_PS2",
  threshold: 3000,
  marker: "MARKER_ANIS_SWEETDEVIL_SHIOKAZE",
  subjectState: {},
};
const ANIS_TEX: AllyCumulativePassive = {
  unitDefinitionId: "UNIT_ANIS_SWEETDEVIL_TEX",
  skillDefinitionId: "SKL_ANIS_SWEETDEVIL_TEX_PS2",
  threshold: 150,
  marker: "MARKER_ANIS_SWEETDEVIL_TEX_SHIOKAZE",
  subjectState: {},
};
const label = (passive: AllyCumulativePassive) => [passive.skillDefinitionId, passive] as const;
const ALL = [NANAE, ANIS, ANIS_TEX].map(label);
const WITH_MARKER = [ANIS, ANIS_TEX].map(label);

const snapshot = loadProductionSnapshot(
  PRODUCTION_CATALOG_DIR,
  ALL.map(([, { unitDefinitionId }]) => unitDefinitionId),
);

const A = "ally:a";
const B = "ally:b";
const POSITIONS = {
  [A]: { column: "LEFT", row: "FRONT" },
  [B]: { column: "CENTER", row: "BACK" },
} as const;

type AllyState = Pick<BoardUnitSpec, "state" | "combatStats" | "unitType">;

function boardOf(
  passive: AllyCumulativePassive,
  allies: Partial<Record<typeof A | typeof B, AllyState>> = {},
): ProductionBoard {
  return productionBoard(snapshot, passive.unitDefinitionId, {
    subject: { state: passive.subjectState },
    allies: ([A, B] as const).map((id) => ({
      id,
      position: POSITIONS[id],
      ...(passive.marker === undefined
        ? {}
        : { markers: [{ markerId: passive.marker, stackCount: 3 }] }),
      ...allies[id],
    })),
  });
}

/** 敵の1行動で、`hits` の味方へ順にダメージを与える。発動した対象PSの回数も返す。 */
function strike(
  passive: AllyCumulativePassive,
  board: ProductionBoard,
  units: readonly BattleUnit[],
  hits: readonly (readonly [target: string, damage: number])[],
  battleId: string,
) {
  const chain = openPassiveChain({
    definitions: board.definitions,
    actorUnitId: "enemy:front",
    battleId,
  });
  let current = units;
  for (const [targetUnitId, damage] of hits) {
    current = observeLifecycleDamageProbe({
      units: current,
      definitions: board.definitions,
      attackerUnitId: "enemy:front",
      targetUnitId,
      // 攻撃力1000・防御力500。
      power: damage / 500,
      battleId,
      onFactEventForPassiveChain: (event, latest) => chain.fireRecorded(event, latest),
    }).units;
  }
  return {
    units: current,
    activations: activatedPassiveSkillIds(chain).filter((id) => id === passive.skillDefinitionId)
      .length,
  };
}

/** 1ヒットずつ別の行動で与え、行動ごとの発動回数を返す。 */
function strikeInTurn(
  passive: AllyCumulativePassive,
  board: ProductionBoard,
  hits: readonly (readonly [target: string, damage: number])[],
) {
  let { units } = board;
  const activations = hits.map((hit, index) => {
    const result = strike(passive, board, units, [hit], `B_ALLY_CUMULATIVE_${index}`);
    units = result.units;
    return result.activations;
  });
  return { units, activations };
}

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;
const stacksOf = (units: readonly BattleUnit[], id: string, markerId: string) =>
  unitIn(units, id)
    .markers.grants.filter((grant) => grant.markerId === createMarkerId(markerId))
    .reduce((total, grant) => total + grant.stackCount, 0);

describe("味方の累計被ダメージで発動するPS（Q-CAT-EFF-21）", () => {
  it.each(ALL)(
    "IT-CAT-ALLYCUM-001 [R-EFF-11] %s: 別々の味方が半分ずつ受けても発動せず、同じ味方が閾値に届いた時に発動する",
    (_, passive) => {
      const half = passive.threshold / 2;
      const { activations } = strikeInTurn(passive, boardOf(passive), [
        [A, half],
        [B, half],
        [B, half],
        [A, half],
      ]);
      expect(activations).toEqual([0, 0, 1, 1]);
    },
  );

  it.each(ALL)(
    "IT-CAT-ALLYCUM-002 [R-EFF-11] %s: 閾値は、ダメージを受けた味方の最大HPで測る",
    (_, passive) => {
      const board = boardOf(passive, {
        [A]: { state: { currentHp: 20000 }, combatStats: { maximumHp: 20000 } },
        [B]: { combatStats: { maximumHp: 5000 } },
      });
      const { activations } = strikeInTurn(passive, board, [
        [A, passive.threshold],
        [B, passive.threshold / 2],
        [A, passive.threshold],
      ]);
      expect(activations).toEqual([0, 1, 1]);
    },
  );

  it.each(WITH_MARKER)(
    "IT-CAT-ALLYCUM-003 [R-PS-04] %s: 閾値に届いた一撃で味方が倒れたら、回復する相手がいないため発動しない",
    (_, passive) => {
      const board = boardOf(passive, { [A]: { state: { currentHp: passive.threshold } } });
      const { units, activations } = strikeInTurn(passive, board, [[A, passive.threshold]]);
      expect(unitIn(units, A).currentHp).toBe(0);
      expect(activations).toEqual([0]);
    },
  );

  it.each([
    ["PHYSICAL", "ACT_NANAE_SOVEREIGN_PS3_PHYSICAL_DMG_DOWN"],
    ["AGILE", "ACT_NANAE_SOVEREIGN_PS3_AGILE_CRIT_UP"],
  ] as const)(
    "IT-CAT-ALLYCUM-007 [R-PS-04] SKL_NANAE_SOVEREIGN_PS3: 閾値に届いた一撃で%sの味方が倒れても、そのタイプの効果を自身へ付与する",
    (unitType, effectActionDefinitionId) => {
      const board = boardOf(NANAE, {
        [A]: { state: { currentHp: NANAE.threshold }, unitType },
      });
      const { units, activations } = strikeInTurn(NANAE, board, [[A, NANAE.threshold]]);
      expect(unitIn(units, A).currentHp).toBe(0);
      expect(activations).toEqual([1]);
      expect(
        unitIn(units, SUBJECT_ID).appliedEffects.map((effect) => effect.effectActionDefinitionId),
      ).toContain(effectActionDefinitionId);
    },
  );

  it.each(ALL)(
    "IT-CAT-ALLYCUM-004 [R-EFF-11] %s: 1回のダメージで閾値を2回超えても発動は1回で、端数はその味方だけに繰り越す",
    (_, passive) => {
      const board = boardOf(passive, {
        [A]: { state: { currentHp: 10000 } },
        [B]: { state: { currentHp: 10000 } },
      });
      const half = passive.threshold / 2;
      const { units, activations } = strikeInTurn(passive, board, [
        [A, passive.threshold * 2.5],
        [B, half],
        [A, half],
      ]);
      expect(activations).toEqual([1, 0, 1]);
      const counters = Object.values(
        unitIn(units, SUBJECT_ID).skillCounters?.[
          createSkillDefinitionId(passive.skillDefinitionId)
        ] ?? {},
      );
      expect(counters).toContainEqual({ value: 3, carry: 0 });
      expect(counters).toContainEqual({ value: 0, carry: half });
    },
  );

  it.each(WITH_MARKER)(
    "IT-CAT-ALLYCUM-005 [R-TGT-13] %s: HP割合が低い別の所持者がいても、ダメージを受けた味方を回復し、その「汐風」を1つ解除する",
    (_, passive) => {
      const board = boardOf(passive, {
        [A]: { state: { currentHp: 3000 } },
        [B]: { state: { currentHp: 10000 } },
      });
      const { units, activations } = strikeInTurn(passive, board, [[B, passive.threshold]]);
      expect(activations).toEqual([1]);
      // 回復量は、アニスの攻撃力1000×47.5%。
      expect([A, B].map((id) => unitIn(units, id).currentHp)).toEqual([
        3000,
        Math.min(10000, 10000 - passive.threshold + 475),
      ]);
      expect([A, B].map((id) => stacksOf(units, id, passive.marker!))).toEqual([3, 2]);
    },
  );

  it.each(WITH_MARKER)(
    "IT-CAT-ALLYCUM-006 [R-EFF-11] %s: 「汐風」が無い間のダメージは数えず、失う前の累計は残す",
    (_, passive) => {
      const board = boardOf(passive);
      const half = passive.threshold / 2;
      const held = unitIn(board.units, A).markers;
      const withMarkers = (units: readonly BattleUnit[], markers: BattleUnit["markers"]) =>
        units.map((unit) => (unit.battleUnitId === A ? { ...unit, markers } : unit));

      const first = strike(passive, board, board.units, [[A, half]], "B_ALLY_CUMULATIVE_HELD");
      const lost = strike(
        passive,
        board,
        withMarkers(first.units, markerHoldingsOf([])),
        [[A, half]],
        "B_ALLY_CUMULATIVE_LOST",
      );
      const again = strike(
        passive,
        board,
        withMarkers(lost.units, held),
        [[A, half]],
        "B_ALLY_CUMULATIVE_AGAIN",
      );
      expect([first, lost, again].map(({ activations }) => activations)).toEqual([0, 0, 1]);
    },
  );
});
