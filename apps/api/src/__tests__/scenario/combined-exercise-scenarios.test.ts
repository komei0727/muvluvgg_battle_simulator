import { describe, expect, it } from "vitest";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import type {
  FormationInput,
  FormationSlotInput,
} from "../../application/simulation/simulate-battle-command.js";
import { SimulateCombinedExerciseUseCase } from "../../application/simulation/simulate-combined-exercise-use-case.js";
import type { SimulateCombinedExerciseResult } from "../../application/simulation/simulation-result-assembler.js";
import { reduceStateDeltas } from "../../domain/battle/events/state-delta-reducer.js";
import type { BattleStateSnapshot } from "../../domain/battle/events/state-delta.js";
import {
  createEncounterId,
  createMemoryDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/**
 * 複合戦術演習（R-CEX-01～07）の基準シナリオ（`12_テスト戦略.md`「複合戦術演習の基準シナリオ」）。
 * 本番Catalogの固定編成と味方を、ユースケースから走らせる。合成した定義での分岐の網羅は
 * `battle.combined-exercise.test.ts`が持ち、ここでは実際のスキル・PS・Markerの上で同じ
 * ルールが成り立つことを固定する。味方の生死は、総力戦のシナリオと同じくモジュール補正の
 * 上書き（R-ENH-08）で決める。
 */
const ENCOUNTER_ID = "ENC_COMBINED_202612";
/** 本番Catalogで15ターン走らせるケースは、カバレッジ計測下でVitest既定の5秒を超える。 */
const LONG_BATTLE_TIMEOUT_MS = 60_000;

const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);

/** 最大HPが1になる強化指定。敵のどの攻撃でも1回で倒れる。 */
const ONE_HP = { module: { hp: { fixed: 0, ratio: -1 } } } as const;
/** 5ターン戦っても倒れない強化指定。 */
const DURABLE = { module: { hp: { ratio: 300 } } } as const;
/** 倒れずに、取り巻きを倒してボスをブレイクさせられる強化指定。 */
const OVERWHELMING = { module: { hp: { ratio: 300 }, attack: { ratio: 30 } } } as const;

function formation(
  units: readonly (readonly [string, FormationSlotInput["enhancement"]?])[],
  memoryDefinitionIds: readonly string[] = [],
): FormationInput {
  return {
    slots: units.map(([unitDefinitionId, enhancement], column) => ({
      unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
      position: { column: column as 0 | 1 | 2, row: "FRONT" },
      ...(enhancement !== undefined ? { enhancement } : {}),
    })),
    memoryDefinitionIds: memoryDefinitionIds.map((id) => createMemoryDefinitionId(id)),
    // R-ENH-01 #3: ユニット単位の強化指定は、編成の強化指定があるときだけ受理される。
    enhancement: {},
  };
}

function run(allyFormations: readonly FormationInput[]): SimulateCombinedExerciseResult {
  return new SimulateCombinedExerciseUseCase({
    battleCatalog: catalog,
    battleIdGenerator: new FixedBattleIdGenerator(["B_CEX"]),
    // 会心判定は0.5未満の会心率で必ず外れる。
    randomSourceFactory: { create: () => ({ next: () => 0.5 }) },
    clock: new ManualClock(0),
  }).execute(
    { allyFormations, encounterId: createEncounterId(ENCOUNTER_ID), logLevel: "DETAILED" },
    { requestId: "combined-exercise-scenario", deadlineEpochMs: Number.MAX_SAFE_INTEGER },
  );
}

const eventsOf = (result: SimulateCombinedExerciseResult, type: string) =>
  result.events.filter((event) => event.type === type);
const details = (event: BattleLogEvent) => event.details as Record<string, unknown>;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** `initialState`に、指定した連番までのイベントが所有する差分を適用した状態。 */
function stateAfter(result: SimulateCombinedExerciseResult, sequence: number): BattleStateSnapshot {
  return reduceStateDeltas(
    result.initialState,
    result.stateTransitions
      .filter((transition) => transition.causedBySequence <= sequence)
      .map((transition) => transition.stateDelta),
  );
}

const enemyStates = (state: BattleStateSnapshot) =>
  Object.entries(state.units).filter(([battleUnitId]) => battleUnitId.startsWith("enemy:"));

describe("combined exercise scenarios (production catalog)", () => {
  it(
    "SCN-BTL-063 [R-CEX-03, R-CEX-04, R-CEX-06, R-CEX-07]: three formations fight five turns each to the turn limit; only the boss breaks, the escorts stay down, and the formation scores add up to the total",
    () => {
      const result = run([
        formation([
          ["UNIT_YURIA_JOKER", OVERWHELMING],
          ["UNIT_KARINA_DOWNER", OVERWHELMING],
        ]),
        formation([["UNIT_FEE_ORGANIZER", DURABLE]]),
        formation([["UNIT_EVIE_ORGANIZER", DURABLE]]),
      ]);

      expect(result).toMatchObject({ completionReason: "TURN_LIMIT_REACHED", completedTurn: 15 });
      expect(
        result.stages.map((stage) => [stage.startTurn, stage.endTurn, stage.endReason]),
      ).toEqual([
        [1, 5, "TURN_LIMIT_REACHED"],
        [6, 10, "TURN_LIMIT_REACHED"],
        [11, 15, "TURN_LIMIT_REACHED"],
      ]);
      expect(sum(result.stages.map((stage) => stage.score))).toBe(result.totalScore);
      expect(sum(result.stages.map((stage) => stage.breakCount))).toBe(result.breakCount);

      expect(result.breakCount).toBeGreaterThan(0);
      expect(
        new Set(eventsOf(result, "UNIT_BROKEN").flatMap((event) => event.targetUnitIds)),
      ).toEqual(new Set([result.bossBattleUnitId]));
      expect(result.escortDefeats).toHaveLength(4);
      for (const { battleUnitId } of result.escortDefeats) {
        expect(result.finalState?.units[battleUnitId]?.hp).toBe(0);
      }

      // スコアを動かすのは、ボスへのダメージとボスの回復だけ。
      const bySequence = new Map(result.events.map((event) => [event.sequence, event]));
      const scoring = result.stateTransitions.filter(
        ({ stateDelta }) => stateDelta.exercise?.totalScore !== undefined,
      );
      expect(scoring.length).toBeGreaterThan(0);
      for (const { causedBySequence } of scoring) {
        expect(bySequence.get(causedBySequence)?.targetUnitIds).toEqual([result.bossBattleUnitId]);
      }
    },
    LONG_BATTLE_TIMEOUT_MS,
  );

  it(
    "SCN-BTL-064 [R-CEX-04, R-CEX-05]: at a formation's end the enemies lose only what the leaving units track — even the undispellable marker — keep every other debuff, HP, resource and cooldown, and react to none of it",
    () => {
      const result = run([
        formation([
          ["UNIT_NINA_ZINA_FRONTRUNNER", DURABLE],
          ["UNIT_CLARA_SANTA", DURABLE],
        ]),
        formation([["UNIT_EVIE_ORGANIZER", DURABLE]]),
      ]);

      const ended = eventsOf(result, "FORMATION_ENDED");
      expect(ended).toHaveLength(1);
      const deployed = eventsOf(result, "FORMATION_DEPLOYED").find(
        (event) => details(event).formationNumber === 2,
      )!;
      const before = stateAfter(result, ended[0]!.sequence - 1);
      const after = stateAfter(result, deployed.sequence);
      const between = result.events.filter(
        ({ sequence }) => sequence > ended[0]!.sequence && sequence < deployed.sequence,
      );

      // 編成の交代の間に起きるのは失効とその能力値の再計算だけで、敵のPS・カウンターは動かない。
      expect(new Set(between.map((event) => event.category))).toEqual(new Set(["FACT"]));
      expect(
        between.filter(({ type }) => /SKILL|PASSIVE|COUNTER|MEMORY|ACTION/.test(type)),
      ).toEqual([]);
      const removed = between.filter(
        ({ type }) => type === "EFFECT_EXPIRED" || type === "MARKER_REMOVED",
      );
      expect(
        new Set(removed.map((event) => String(details(event).reason))).has(
          "SOURCE_FORMATION_ENDED",
        ),
      ).toBe(true);

      let undispellable = 0;
      let survivors = 0;
      for (const [battleUnitId, enemyBefore] of enemyStates(before)) {
        const enemyAfter = after.units[battleUnitId as keyof typeof after.units]!;
        const { effects, markers, combatStats: _before, ...restBefore } = enemyBefore;
        const {
          effects: effectsAfter,
          markers: markersAfter,
          combatStats: _after,
          ...restAfter
        } = enemyAfter;
        expect(restAfter, battleUnitId).toEqual(restBefore);

        // ニーナ／ジーナが敵へ付けるデバフは、どれも行動で数えるMarkerか、その連動の子。
        const stays = (grant: { readonly effectInstanceId: string }) =>
          effectsAfter?.some((other) => other.effectInstanceId === grant.effectInstanceId);
        for (const grant of effects ?? []) {
          expect(Boolean(stays(grant)), `${battleUnitId} ${JSON.stringify(grant)}`).toBe(
            !String(grant.effectDefinitionId).startsWith("ACT_NINA_ZINA_FRONTRUNNER"),
          );
        }
        survivors += effectsAfter?.length ?? 0;
        undispellable += (markers ?? []).filter(
          (marker) => marker.markerId === "MARKER_NINA_ZINA_FRONTRUNNER_EX_DEBUFF",
        ).length;
        expect(
          (markersAfter ?? []).filter((marker) =>
            String(marker.markerId).startsWith("MARKER_NINA_ZINA_FRONTRUNNER"),
          ),
        ).toEqual([]);
      }
      expect(undispellable).toBeGreaterThan(0);
      expect(survivors).toBeGreaterThan(0);
    },
    LONG_BATTLE_TIMEOUT_MS,
  );

  it(
    "SCN-BTL-068 [R-CEX-05]: an enemy-debuffing memory brought by every formation never stacks, and leaves with the formation that brought it",
    () => {
      const DEBUFF = "ACT_MEM_OJOSAMA_MANNERS_ENEMY_DMG_UP";
      /** 各編成の最初のターンに行動が始まる時点で、敵が保持するデバフの大きさ（保持者ごと）。 */
      const debuffsAtOpening = (
        memories: readonly (readonly string[])[],
      ): readonly (readonly (readonly number[])[])[] => {
        const result = run(
          memories.map((ids) => formation([["UNIT_FEE_ORGANIZER", DURABLE]], ids)),
        );
        return result.stages.map(({ startTurn }) => {
          const queue = eventsOf(result, "ACTION_QUEUE_CREATED").find(
            ({ turnNumber }) => turnNumber === startTurn,
          )!;
          return enemyStates(stateAfter(result, queue.sequence))
            .map(([, enemy]) =>
              (enemy.effects ?? [])
                .filter(({ effectDefinitionId }) => effectDefinitionId === DEBUFF)
                .map(({ magnitude }) => magnitude),
            )
            .filter((magnitudes) => magnitudes.length > 0);
        });
      };

      const manners = ["MEM_OJOSAMA_MANNERS"];
      const everyFormation = debuffsAtOpening([manners, manners, manners]);
      expect(everyFormation).toHaveLength(3);
      for (const holders of everyFormation) {
        expect(holders.length).toBeGreaterThan(0);
        expect(holders.every((magnitudes) => magnitudes.length === 1)).toBe(true);
        expect(new Set(holders.flat())).toEqual(new Set([0.075]));
      }

      const [first, second] = debuffsAtOpening([manners, []]);
      expect(first).toEqual(everyFormation[0]);
      expect(second).toEqual([]);
    },
    LONG_BATTLE_TIMEOUT_MS,
  );

  it("SCN-BTL-065 [R-CEX-04, R-CEX-07]: a formation wiped mid-turn has the rest of its turn cut short but the turn still ends normally, also for the last formation, and only then the battle ends as ALLY_DEFEATED", () => {
    const result = run([
      formation([["UNIT_FEE_ORGANIZER", ONE_HP]]),
      formation([["UNIT_EVIE_ORGANIZER", ONE_HP]]),
    ]);

    expect(result).toMatchObject({ completionReason: "ALLY_DEFEATED", completedTurn: 2 });
    expect(result.stages.map((stage) => [stage.startTurn, stage.endTurn, stage.endReason])).toEqual(
      [
        [1, 1, "DEFEATED"],
        [2, 2, "DEFEATED"],
      ],
    );
    const defeats = eventsOf(result, "FORMATION_DEFEATED");
    expect(defeats.map((event) => event.turnNumber)).toEqual([1, 2]);
    for (const { sequence, turnNumber } of defeats) {
      const later = result.events.filter(
        (event) => event.sequence > sequence && event.turnNumber === turnNumber,
      );
      const types = later.map((event) => event.type);
      expect(types).not.toContain("ACTION_STARTED");
      expect(types.indexOf("TURN_COMPLETING")).toBeGreaterThanOrEqual(0);
      expect(types.indexOf("TURN_COMPLETED")).toBeGreaterThan(types.indexOf("TURN_COMPLETING"));
    }
    // 最後の編成は編成の終了処理を行わず、ターンの完了に続けて戦闘が終わる。
    expect(eventsOf(result, "FORMATION_ENDED").map((event) => event.turnNumber)).toEqual([1]);
    expect(result.events.at(-1)?.type).toBe("BATTLE_COMPLETED");
  });

  it(
    "SCN-BTL-066 [R-CEX-02, R-CEX-07]: the same unit deployed in every formation starts with HP, attack and defense halved the second time and cut to 1% the third",
    () => {
      const fee = () => formation([["UNIT_FEE_ORGANIZER", DURABLE]]);
      const result = run([fee(), fee(), fee()]);

      const allies = result.unitRoster.filter((entry) => entry.side === "ALLY");
      expect(allies.map((entry) => entry.appearanceNumber)).toEqual([1, 2, 3]);
      const [first, second, third] = allies.map((entry) => entry.combatStats);
      for (const stat of ["attack", "defense", "maximumHp"] as const) {
        expect(second![stat] / first![stat], stat).toBeCloseTo(0.5, 3);
        expect(third![stat] / first![stat], stat).toBeCloseTo(0.01, 3);
      }
      expect(second!.actionSpeed).toBe(first!.actionSpeed);
      expect(third!.actionSpeed).toBe(first!.actionSpeed);
    },
    LONG_BATTLE_TIMEOUT_MS,
  );

  it(
    "SCN-BTL-067 [R-CEX-03]: a passive that skips turn 1 skips the first turn of every formation, for the enemy as well as for a formation that joins on turn 6",
    () => {
      const maid = () =>
        formation([
          ["UNIT_LUCIE_MAID", DURABLE],
          ["UNIT_FEE_ORGANIZER", DURABLE],
        ]);
      const result = run([maid(), maid()]);

      const activationTurns = (skillDefinitionId: string) =>
        new Set(
          eventsOf(result, "PASSIVE_ACTIVATED")
            .filter((event) => details(event).skillDefinitionId === skillDefinitionId)
            .map((event) => event.turnNumber),
        );
      for (const skill of ["SKL_LUCIE_MAID_PS2", "SKL_PLANENO_CEX_PS1"]) {
        const turns = activationTurns(skill);
        expect(turns.has(1), `${skill} on turn 1`).toBe(false);
        expect(turns.has(6), `${skill} on turn 6`).toBe(false);
        expect(turns.has(7), `${skill} on turn 7`).toBe(true);
      }
    },
    LONG_BATTLE_TIMEOUT_MS,
  );
});
