import { describe, expect, it } from "vitest";
import { settleDeathSurvivalUsesSteps } from "./attack-settlement.js";
import {
  createAttackConsumptionScope,
  reservedDeathSurvivalsFor,
} from "./effect-duration-consumption.js";
import type { EffectActionGroupContext } from "./effect-action-group-context.js";
import type {
  AttackDeathSurvivalEntry,
  DeathSurvivalSelection,
} from "../../combat/defensive-intervention-policy.js";
import type { BattleUnit } from "../../model/battle-unit.js";
import { createHitPoint } from "../../model/resource-gauge.js";
import { EventRecorder } from "../../events/event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../../shared/ids.js";
import { createEffectInstanceId } from "../../../shared/event-ids.js";
import {
  effectActionGroupContext,
  loadProductionSnapshot,
} from "../../../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  applyPrecedingActions,
  productionBoard,
} from "../../../../testing/production-unit/skill-behaviour.js";

/**
 * R-INT-01 #5: 致死耐えを使ってから精算するまでに、元の効果・最大HP・生存が変わった場合の精算。
 * 耐えた本人は`ally:subject`（最大HP10000、耐えた後のHP1）、効果は攻撃後に最大HPの50%を
 * 回復するオルガPS2。
 */
const SURVIVAL = "ACT_OLGA_VETERAN_PS2_DEATH_SURVIVAL";
const HOLDER = createBattleUnitId("ally:subject");
const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, ["UNIT_OLGA_VETERAN"]);

function survived() {
  const board = productionBoard(snapshot, "UNIT_OLGA_VETERAN", {
    subject: { state: { currentHp: createHitPoint(1, 10000) } },
  });
  const units = applyPrecedingActions(board, [
    { effectActionDefinitionId: SURVIVAL, target: "SELF" },
  ]);
  const holder = units.find((unit) => unit.battleUnitId === HOLDER)!;
  const effect = holder.appliedEffects.find(
    (candidate) => candidate.effectActionDefinitionId === SURVIVAL,
  )!;
  const selection: DeathSurvivalSelection = {
    effectInstanceId: effect.effectInstanceId,
    effectActionDefinitionId: effect.effectActionDefinitionId,
    ...effect.deathSurvival!,
  };
  const entry: AttackDeathSurvivalEntry = { selection, usedOrder: 0, state: "PENDING" };
  const recorder = new EventRecorder(createBattleId("B_SETTLEMENT"));
  const seed = recorder.record({
    eventType: "TurnStarted",
    category: "FACT",
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    payload: { turnNumber: 1 },
  });
  const context = effectActionGroupContext({
    actor: units.find((unit) => unit.side === "ENEMY")!,
    skillId: "SKL_OLGA_VETERAN_PS2",
    definitions: board.definitions,
    recorder,
    rootEventId: seed.eventId,
  });
  return { units, effect, entry, context, recorder, rootEventId: seed.eventId };
}

function settle(
  fixture: ReturnType<typeof survived>,
  units: readonly BattleUnit[] = fixture.units,
) {
  const uses = [[HOLDER, fixture.entry]] as const;
  const steps = settleDeathSurvivalUsesSteps(fixture.context, units, uses, fixture.rootEventId);
  let step = steps.next();
  while (!step.done) {
    step = steps.next(step.value.units);
  }
  const after = step.value.units.find((unit) => unit.battleUnitId === HOLDER)!;
  const events = fixture.recorder.getEvents().slice(1);
  return {
    units: step.value.units,
    hp: after.currentHp as number,
    remaining: after.appliedEffects
      .filter((effect) => effect.effectActionDefinitionId === SURVIVAL)
      .map((effect) => effect.duration.consumptionRemaining),
    consumed: events.filter((event) => event.eventType === "EffectConsumptionChanged").length,
    heals: events.filter((event) => event.eventType === "HealApplied"),
  };
}

function withHolder(
  units: readonly BattleUnit[],
  change: (unit: BattleUnit) => BattleUnit,
): readonly BattleUnit[] {
  return units.map((unit) => (unit.battleUnitId === HOLDER ? change(unit) : unit));
}

describe("致死耐えの精算（R-INT-01 #5）", () => {
  it("UT-R-INT-01-024: 精算前に元の効果が解除されても1回だけ回復し、再付与された同じ定義の効果は消費しない", () => {
    const fixture = survived();
    const regranted = {
      ...fixture.effect,
      effectInstanceId: createEffectInstanceId("EFFECT_REGRANTED"),
    };
    for (const [appliedEffects, remaining] of [
      [[], []],
      [[regranted], [1]],
    ] as const) {
      const run = survived();
      const result = settle(
        run,
        withHolder(run.units, (unit) => ({ ...unit, appliedEffects })),
      );
      expect(result).toMatchObject({ hp: 5001, remaining, consumed: 0 });
      expect(result.heals).toHaveLength(1);
      expect(run.entry.state).toBe("SETTLED");
      // 同じ使用を再度渡しても、回復を繰り返さない。
      expect(settle(run, result.units).hp).toBe(5001);
      expect(run.recorder.getEvents().filter((e) => e.eventType === "HealApplied")).toHaveLength(1);
    }
  });

  it("UT-R-INT-01-025: AFTER_ATTACKの回復量は、耐えた時点ではなく回復時の最大HPで計算する", () => {
    for (const [maximumHp, hp] of [
      [12000, 6001],
      [10000, 5001],
      [8000, 4001],
    ] as const) {
      const run = survived();
      const result = settle(
        run,
        withHolder(run.units, (unit) => ({
          ...unit,
          currentHp: createHitPoint(1, maximumHp),
          combatStats: { ...unit.combatStats, maximumHp },
          // 効果の失効時に基礎値から再計算されるため、基礎値も合わせる。
          baseCombatStats: { ...unit.baseCombatStats, maximumHp },
        })),
      );
      expect(result).toMatchObject({ hp, remaining: [], consumed: 1 });
      expect(result.heals).toHaveLength(1);
    }
  });

  it("UT-R-INT-01-026: 精算前に戦闘不能になった本人は回復しないが、使用の精算は完了する", () => {
    const run = survived();
    const result = settle(
      run,
      withHolder(run.units, (unit) => ({ ...unit, currentHp: createHitPoint(0, 10000) })),
    );
    expect(result.hp).toBe(0);
    expect(result.heals).toEqual([]);
    expect(run.entry.state).toBe("SETTLED");
  });

  it("UT-R-INT-01-027: 味方が付与した致死耐えでも、回復者と回復対象は耐えた本人になる", () => {
    const run = survived();
    const result = settle(
      run,
      withHolder(run.units, (unit) => ({
        ...unit,
        appliedEffects: unit.appliedEffects.map((effect) => ({
          ...effect,
          sourceUnitId: createBattleUnitId("ally:granter"),
        })),
      })),
    );
    expect(
      result.heals.map(({ sourceUnitId, targetUnitIds }) => [sourceUnitId, targetUnitIds]),
    ).toEqual([[HOLDER, [HOLDER]]]);
  });
});

describe("致死耐えの予約回数（R-INT-01 #5）", () => {
  it("UT-R-INT-01-028: 致死を受けるユニットの未精算の使用だけを、同じ使用は1回・別々の使用は各1回と数える", () => {
    const { context, entry } = survived();
    const other = createBattleUnitId("ally:other");
    const scopeWith = (...uses: readonly (readonly [string, AttackDeathSurvivalEntry])[]) => {
      const scope = createAttackConsumptionScope();
      for (const [unitId, use] of uses) {
        scope.deathSurvivals.set(createBattleUnitId(unitId), use);
      }
      return scope;
    };
    const separateUse = { ...entry };
    const own = scopeWith([HOLDER, { ...entry }]);
    const holding: EffectActionGroupContext = {
      ...context,
      heldAttackScopes: [
        scopeWith([HOLDER, entry], [other, { ...entry }]),
        scopeWith([HOLDER, entry]),
        scopeWith([HOLDER, separateUse]),
        scopeWith([HOLDER, { ...entry, state: "SETTLED" }]),
        own,
      ],
    };
    const id = entry.selection.effectInstanceId;
    expect(reservedDeathSurvivalsFor(holding, HOLDER, own)).toEqual(new Map([[id, 2]]));
    expect(reservedDeathSurvivalsFor(holding, other, own)).toEqual(new Map([[id, 1]]));
    expect(reservedDeathSurvivalsFor(holding, createBattleUnitId("ally:none"), own).size).toBe(0);
  });
});
