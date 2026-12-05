import { describe, expect, it } from "vitest";
import { createBattleStateReplay } from "../../entities/battle-state-replay.js";
import type { RosterEntry } from "../../entities/roster.js";
import {
  createEffectLabeler,
  type EffectLabelEffectSummary,
} from "../../lib/effect-display-label.js";
import type {
  BattleLogEventResponse,
  BattleLogResponse,
  BattleStateResponse,
  BattleUnitStateResponse,
  StateTransitionResponse,
} from "../../shared/api/api-contract.js";
import { buildRosterIndex } from "../details/event-presentation.js";
import { buildCombatStatTimeline } from "../effect-trace/combat-stat-timeline.js";
import type { TraceStatField, TraceStatView, TraceUnitDetailView } from "./trace-board-view.js";
import { projectActionSegments } from "./action-segment-projector.js";
import { projectTraceBoard } from "./trace-board-projector.js";
import {
  createTraceUnitDetailSource,
  projectTraceUnitDetail,
} from "./trace-unit-detail-projector.js";

const ALLY = "ally:1";
const ALLY_2 = "ally:2";
const ENEMY = "enemy:1";
const LATE = "ally:9";
const ROSTER_ENTRIES: readonly RosterEntry[] = [
  { battleUnitId: ALLY, unitDefinitionId: "UNIT_A", side: "ALLY", displayName: "【先駆】味方A" },
  { battleUnitId: ALLY_2, unitDefinitionId: "UNIT_B", side: "ALLY", displayName: "味方B" },
  { battleUnitId: ENEMY, unitDefinitionId: "UNIT_C", side: "ENEMY", displayName: "敵C" },
  { battleUnitId: LATE, unitDefinitionId: "UNIT_L", side: "ALLY", displayName: "後発L" },
];
const ROSTER = buildRosterIndex(ROSTER_ENTRIES);

const BASE_STATS = {
  attack: 1000,
  defense: 100,
  criticalRate: 20,
  actionSpeed: 500,
  affinityBonus: 25,
  criticalDamageBonus: 50,
};

function unit(
  battleUnitId: string,
  side: "ALLY" | "ENEMY",
  overrides: Record<string, unknown> = {},
): BattleUnitStateResponse {
  return {
    battleUnitId,
    unitDefinitionId: "UNIT_X",
    side,
    formationPosition: { column: 0, row: "FRONT" },
    combatStatus: "ACTIVE",
    combatStats: { ...BASE_STATS },
    hp: { current: 1000, maximum: 1000 },
    shields: { physical: 0, energy: 0, untyped: 0 },
    effects: [],
    markers: [],
    ...overrides,
  };
}

interface EffectSeed {
  readonly instanceId: string;
  readonly definitionId: string;
  readonly category?: string;
  readonly stackMode?: "STACKABLE" | "NON_STACKING";
  readonly isEffective?: boolean;
  readonly sourceUnitId?: string;
  readonly sourceSide?: string;
  readonly duration?: { readonly unit: string; readonly remaining: number };
  /** `EFFECT_APPLIED.details.effectKind`。`null`で省く。 */
  readonly effectKind?: string | null;
}

/**
 * 1イベント＝1版の戦闘ログを組み立てる。状態を変えるイベントにだけ状態遷移を置き、
 * 遷移の`causedBySequence`はそのイベントの`sequence`とする（実応答と同じ対応）。
 */
class Scenario {
  readonly events: BattleLogEventResponse[] = [];
  readonly transitions: StateTransitionResponse[] = [];
  private sequence = 0;
  private readonly effectSnapshots = new Map<string, Record<string, unknown>>();

  private readonly initialUnits: readonly BattleUnitStateResponse[];

  constructor(initialUnits: readonly BattleUnitStateResponse[]) {
    this.initialUnits = initialUnits;
  }

  private push(
    type: string,
    details: Record<string, unknown>,
    options: { readonly parent?: number; readonly delta?: Record<string, unknown> } = {},
  ): number {
    this.sequence += 1;
    const sequence = this.sequence;
    this.events.push({
      sequence,
      type,
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 1,
      rootSequence: 1,
      targetUnitIds: [],
      stateVersionBefore: sequence - 1,
      stateVersionAfter: options.delta !== undefined ? sequence : sequence - 1,
      ...(options.parent !== undefined ? { parentSequence: options.parent } : {}),
      details,
    });
    if (options.delta !== undefined) {
      this.transitions.push({
        causedBySequence: sequence,
        stateVersionBefore: sequence - 1,
        stateVersionAfter: sequence,
        delta: options.delta,
      });
    }
    return sequence;
  }

  /** 状態を変えないイベント（発動など）。版を進めないよう遷移を置かない。 */
  note(type: string, details: Record<string, unknown> = {}, parent?: number): number {
    return this.push(type, details, parent !== undefined ? { parent } : {});
  }

  grant(battleUnitId: string, seed: EffectSeed, parent?: number): number {
    const snapshot: Record<string, unknown> = {
      effectInstanceId: seed.instanceId,
      effectDefinitionId: seed.definitionId,
      category: seed.category ?? "BUFF",
      effectKindKey: seed.definitionId,
      stackMode: seed.stackMode ?? "STACKABLE",
      isEffective: seed.isEffective ?? true,
      value: null,
      appliedTurnNumber: 1,
      ...(seed.sourceUnitId !== undefined ? { sourceUnitId: seed.sourceUnitId } : {}),
      ...(seed.sourceSide !== undefined ? { sourceSide: seed.sourceSide } : {}),
      ...(seed.duration !== undefined ? { duration: seed.duration } : {}),
    };
    this.effectSnapshots.set(seed.instanceId, snapshot);
    const effectKind = seed.effectKind === undefined ? "APPLY_STAT_MOD" : seed.effectKind;
    return this.push(
      "EFFECT_APPLIED",
      {
        effectInstanceId: seed.instanceId,
        effectActionDefinitionId: seed.definitionId,
        targetUnitId: battleUnitId,
        ...(effectKind !== null ? { effectKind } : {}),
      },
      {
        ...(parent !== undefined ? { parent } : {}),
        delta: { units: { [battleUnitId]: { effects: { added: [snapshot] } } } },
      },
    );
  }

  end(
    battleUnitId: string,
    instanceId: string,
    type: "EFFECT_EXPIRED" | "EFFECT_REMOVED" = "EFFECT_EXPIRED",
  ): number {
    const snapshot = this.effectSnapshots.get(instanceId);
    return this.push(
      type,
      {
        effectInstanceId: instanceId,
        effectActionDefinitionId: snapshot?.["effectDefinitionId"],
      },
      { delta: { units: { [battleUnitId]: { effects: { removed: [{ id: instanceId }] } } } } },
    );
  }

  /** 重複なしの採用の切り替え。`before`・`after`の効果の`isEffective`を状態でも入れ替える。 */
  switchEffective(
    battleUnitId: string,
    before: string | undefined,
    after: string | undefined,
    parent: number,
  ): number {
    const updated: { id: string; before: unknown; after: unknown }[] = [];
    for (const [id, isEffective] of [
      [before, false],
      [after, true],
    ] as const) {
      const snapshot = id === undefined ? undefined : this.effectSnapshots.get(id);
      if (id !== undefined && snapshot !== undefined) {
        const next = { ...snapshot, isEffective };
        updated.push({ id, before: snapshot, after: next });
        this.effectSnapshots.set(id, next);
      }
    }
    return this.push(
      "EFFECTIVE_EFFECT_CHANGED",
      {
        battleUnitId,
        kindKey: "KIND",
        ...(before !== undefined ? { before } : {}),
        ...(after !== undefined ? { after } : {}),
      },
      {
        parent,
        ...(updated.length > 0
          ? { delta: { units: { [battleUnitId]: { effects: { updated } } } } }
          : {}),
      },
    );
  }

  stat(
    battleUnitId: string,
    field: TraceStatField,
    before: number,
    after: number,
    parent: number | undefined,
    reason = "EFFECT_APPLIED",
  ): number {
    const change = { before, after };
    return this.push(
      "COMBAT_STAT_CHANGED",
      { battleUnitId, stat: field, before, after, reason },
      {
        ...(parent !== undefined ? { parent } : {}),
        delta: {
          units: {
            [battleUnitId]:
              field === "maximumHp" ? { hpMaximum: change } : { combatStats: { [field]: change } },
          },
        },
      },
    );
  }

  /** 状態の他の値だけを変える遷移（演習のスコア・ブレイク数など）。 */
  change(type: string, delta: Record<string, unknown>, parent?: number): number {
    return this.push(type, {}, { ...(parent !== undefined ? { parent } : {}), delta });
  }

  get latestVersion(): number {
    return this.sequence;
  }

  response(): BattleLogResponse {
    return {
      schemaVersion: 1,
      battleId: "b-1",
      catalogRevision: "rev-1",
      initialState: { units: [...this.initialUnits] },
      unitSummaries: [],
      events: this.events,
      stateTransitions: this.transitions,
    };
  }
}

interface DetailOptions {
  readonly battleUnitId?: string;
  readonly version?: number;
  readonly effects?: readonly EffectLabelEffectSummary[];
  readonly exercise?: boolean;
  readonly labeled?: boolean;
}

function detailOf(scenario: Scenario, options: DetailOptions = {}): TraceUnitDetailView {
  const response = scenario.response();
  const replay = createBattleStateReplay<BattleStateResponse>(
    response.initialState,
    response.stateTransitions,
    [0],
  );
  // 行動トレースと同じく、状態を変えないイベントの版は遷移のある範囲へ寄せる
  const version = Math.min(options.version ?? scenario.latestVersion, replay.latestVersion);
  const state = replay.stateAt(version);
  const battleUnitId = options.battleUnitId ?? ALLY;
  const target = state.units.find((u) => u.battleUnitId === battleUnitId);
  expect(target).toBeDefined();
  const source = createTraceUnitDetailSource(response, {
    timeline: buildCombatStatTimeline(response),
    ...(options.effects !== undefined ? { effects: options.effects } : {}),
    ...(options.exercise === true ? { exercise: replay } : {}),
  });
  const side = target!.side === "ENEMY" ? "ENEMY" : "ALLY";
  return projectTraceUnitDetail({
    unit: target!,
    side,
    column: 0,
    row: "FRONT",
    displayName: ROSTER.get(battleUnitId)?.displayName ?? battleUnitId,
    stateVersion: version,
    source,
    roster: ROSTER,
    ...(options.labeled === true
      ? {
          labeler: createEffectLabeler(
            options.effects !== undefined ? { effects: options.effects } : undefined,
            ROSTER,
            response.events,
          ),
        }
      : {}),
  });
}

function statOf(detail: TraceUnitDetailView, field: TraceStatField): TraceStatView {
  const stat = detail.stats.find((candidate) => candidate.field === field);
  expect(stat).toBeDefined();
  return stat!;
}

/** 内訳の効果インスタンスIDと増減の組（並びは問わない）。 */
function breakdownOf(stat: TraceStatView): Record<string, number> {
  return Object.fromEntries(stat.contributions.map((entry) => [entry.key, entry.amount]));
}

describe("projectTraceUnitDetail", () => {
  it("UI-UT-ATR-047: 7項目の基本・増減・実効を持ち、戦闘開始時のメモリー効果は内訳に入って基本に含まれず、打ち消しあった効果は内訳に無い", () => {
    const scenario = new Scenario([unit(ALLY, "ALLY"), unit(ENEMY, "ENEMY")]);
    scenario.note("BATTLE_STARTED");
    const memory = scenario.note("MEMORY_TRIGGERED");
    const memoryGrant = scenario.grant(
      ALLY,
      { instanceId: "ei-mem", definitionId: "ACT_MEM", sourceSide: "ALLY" },
      memory,
    );
    scenario.stat(ALLY, "attack", 1000, 1100, memoryGrant);
    const buff = scenario.grant(ALLY, {
      instanceId: "ei-buff",
      definitionId: "ACT_BUFF",
      sourceUnitId: ALLY_2,
    });
    scenario.stat(ALLY, "attack", 1100, 1300, buff);
    scenario.stat(ALLY, "maximumHp", 1000, 1200, buff);
    const flash = scenario.grant(ALLY, { instanceId: "ei-flash", definitionId: "ACT_FLASH" });
    scenario.stat(ALLY, "defense", 100, 150, flash);
    const flashEnd = scenario.end(ALLY, "ei-flash");
    scenario.stat(ALLY, "defense", 150, 100, flashEnd, "EFFECT_EXPIRED");

    const detail = detailOf(scenario);

    expect(detail.stats.map((stat) => stat.field)).toEqual([
      "attack",
      "defense",
      "criticalRate",
      "actionSpeed",
      "affinityBonus",
      "criticalDamageBonus",
      "maximumHp",
    ]);
    const attack = statOf(detail, "attack");
    expect(attack).toMatchObject({
      base: 1000,
      effective: 1300,
      delta: 300,
      breakdownUnknown: false,
    });
    expect(breakdownOf(attack)).toEqual({ "ei-mem": 100, "ei-buff": 200 });
    expect(statOf(detail, "maximumHp")).toMatchObject({ base: 1000, effective: 1200, delta: 200 });
    // 付与と失効で打ち消しあった効果は内訳に出さない
    expect(statOf(detail, "defense")).toMatchObject({
      base: 100,
      effective: 100,
      delta: 0,
      contributions: [],
    });
    expect(statOf(detail, "criticalRate")).toMatchObject({ base: 20, effective: 20, delta: 0 });
  });

  it("UI-UT-ATR-054: 盤面の投影が詳細の出所を渡されたときだけ、盤面の各ユニットに範囲の後の版の詳細を付ける", () => {
    const scenario = new Scenario([
      unit(ALLY, "ALLY"),
      unit(ENEMY, "ENEMY", { formationPosition: { column: 2, row: "REAR" } }),
    ]);
    const actionStarted = scenario.note("ACTION_STARTED", { actorUnitId: ALLY });
    const buff = scenario.grant(
      ALLY,
      { instanceId: "ei-buff", definitionId: "ACT_BUFF" },
      actionStarted,
    );
    scenario.stat(ALLY, "attack", 1000, 1250, buff);
    const response = scenario.response();
    const events = response.events.map((event) => ({ ...event, actionId: "B:action:1" }));
    const [segment] = projectActionSegments(events, ROSTER_ENTRIES);
    const replay = createBattleStateReplay<BattleStateResponse>(
      response.initialState,
      response.stateTransitions,
      [0],
    );
    const input = {
      before: replay.stateAt(0),
      after: replay.stateAt(replay.latestVersion),
      segment: segment!,
      steps: [],
      roster: ROSTER,
      actionOrders: new Map<string, number>(),
    };
    const source = createTraceUnitDetailSource(response, {
      timeline: buildCombatStatTimeline(response),
    });

    const withDetail = projectTraceBoard({
      ...input,
      detail: { source, stateVersion: replay.latestVersion },
    });

    const ally = withDetail.units.find((card) => card.battleUnitId === ALLY);
    expect(ally?.detail).toMatchObject({ battleUnitId: ALLY, side: "ALLY", column: 0 });
    expect(breakdownOf(statOf(ally!.detail!, "attack"))).toEqual({ "ei-buff": 250 });
    const enemy = withDetail.units.find((card) => card.battleUnitId === ENEMY);
    expect(enemy?.detail).toMatchObject({ side: "ENEMY", column: 2, row: "REAR" });
    expect(projectTraceBoard(input).units.every((card) => card.detail === undefined)).toBe(true);
  });

  it("UI-UT-ATR-048: 版の内訳がその版までの遷移だけを含み、重複なし効果の採用の切り替えで内訳が採用中の効果インスタンスへ移る", () => {
    const scenario = new Scenario([unit(ALLY, "ALLY")]);
    const nonStacking = { stackMode: "NON_STACKING" as const };
    // 弱いバフA（+10）
    const grantA = scenario.grant(ALLY, {
      instanceId: "ei-a",
      definitionId: "ACT_A",
      ...nonStacking,
    });
    const afterA = scenario.stat(ALLY, "attack", 1000, 1010, grantA);
    // 強いバフB（+20）: Aは次点になる
    const grantB = scenario.grant(ALLY, {
      instanceId: "ei-b",
      definitionId: "ACT_B",
      ...nonStacking,
    });
    const switchToB = scenario.switchEffective(ALLY, "ei-a", "ei-b", grantB);
    const afterB = scenario.stat(ALLY, "attack", 1010, 1020, switchToB);
    // 弱いバフC（次点のまま。採用は変わらずステータスも変わらない）
    const afterC = scenario.grant(ALLY, {
      instanceId: "ei-c",
      definitionId: "ACT_C",
      isEffective: false,
      ...nonStacking,
    });
    // Bの失効でAが繰り上がる
    const endB = scenario.end(ALLY, "ei-b");
    const switchToA = scenario.switchEffective(ALLY, "ei-b", "ei-a", endB);
    const afterEndB = scenario.stat(ALLY, "attack", 1020, 1010, switchToA, "EFFECT_EXPIRED");
    // 次点Cの解除は内訳を変えない
    const afterRemoveC = scenario.end(ALLY, "ei-c", "EFFECT_REMOVED");
    // 次点のいない最後の効果Aの失効
    const endA = scenario.end(ALLY, "ei-a");
    const switchToNone = scenario.switchEffective(ALLY, "ei-a", undefined, endA);
    const afterEndA = scenario.stat(ALLY, "attack", 1010, 1000, switchToNone, "EFFECT_EXPIRED");

    const attackAt = (version: number) => statOf(detailOf(scenario, { version }), "attack");

    // 遷移の無い版: 内訳を持たず、基本と実効が等しい
    expect(attackAt(0)).toMatchObject({ base: 1000, effective: 1000, delta: 0, contributions: [] });
    // 付与の直前・直後
    expect(breakdownOf(attackAt(grantA))).toEqual({});
    expect(attackAt(afterA)).toMatchObject({ effective: 1010, delta: 10 });
    expect(breakdownOf(attackAt(afterA))).toEqual({ "ei-a": 10 });
    // Bだけが増加分を持ち、次点のAは内訳に無い
    expect(attackAt(afterB)).toMatchObject({ effective: 1020, breakdownUnknown: false });
    expect(breakdownOf(attackAt(afterB))).toEqual({ "ei-b": 20 });
    expect(breakdownOf(attackAt(afterC))).toEqual({ "ei-b": 20 });
    // Bが失効してAが繰り上がる
    expect(attackAt(afterEndB)).toMatchObject({ effective: 1010, breakdownUnknown: false });
    expect(breakdownOf(attackAt(afterEndB))).toEqual({ "ei-a": 10 });
    expect(breakdownOf(attackAt(afterRemoveC))).toEqual({ "ei-a": 10 });
    // 最後の効果の失効で増加分が相殺されて消える
    expect(attackAt(afterEndA)).toMatchObject({
      effective: 1000,
      delta: 0,
      breakdownUnknown: false,
      contributions: [],
    });
  });

  it("UI-UT-ATR-049: 演習のブレイク強化が効果へ帰属せず「ブレイク強化」の内訳になり、敵がその版のブレイク数を持つ", () => {
    const scenario = new Scenario([unit(ALLY, "ALLY"), unit(ENEMY, "ENEMY")]);
    const dot = scenario.grant(ENEMY, {
      instanceId: "ei-dot",
      definitionId: "ACT_DOT",
      category: "DEBUFF",
      effectKind: "APPLY_CONTINUOUS_DAMAGE",
    });
    const beforeBreak = scenario.change("EXERCISE_SCORE_CHANGED", {
      exercise: { totalScore: { before: 0, after: 100 } },
    });
    // 継続ダメージによるブレイク: 祖先に効果の付与を持つ
    const broken = scenario.change(
      "UNIT_BROKEN",
      { exercise: { breakCount: { before: 0, after: 1 } } },
      dot,
    );
    const enhanced = scenario.stat(ENEMY, "attack", 1000, 1300, broken, "BREAK_ENHANCEMENT");

    const enemyAt = (version: number) =>
      detailOf(scenario, { battleUnitId: ENEMY, version, exercise: true });

    expect(enemyAt(beforeBreak).breakCount).toBe(0);
    const after = enemyAt(enhanced);
    expect(after.breakCount).toBe(1);
    const attack = statOf(after, "attack");
    expect(attack).toMatchObject({ base: 1000, effective: 1300, breakdownUnknown: false });
    expect(attack.contributions).toEqual([
      { kind: "BREAK_ENHANCEMENT", key: "break", amount: 300 },
    ]);
    // 味方はブレイク数を持たない
    expect(detailOf(scenario, { exercise: true }).breakCount).toBeUndefined();
    // 演習であることを渡さなければ持たない
    expect(detailOf(scenario, { battleUnitId: ENEMY }).breakCount).toBeUndefined();

    // ブレイクの差分が無い演習（スコアだけ）と、演習の差分が1つも無い演習では0
    const scoreOnly = new Scenario([unit(ENEMY, "ENEMY")]);
    scoreOnly.change("EXERCISE_SCORE_CHANGED", {
      exercise: { totalScore: { before: 0, after: 100 } },
    });
    expect(detailOf(scoreOnly, { battleUnitId: ENEMY, exercise: true }).breakCount).toBe(0);
    const noExerciseDelta = new Scenario([unit(ENEMY, "ENEMY")]);
    noExerciseDelta.note("BATTLE_STARTED");
    expect(detailOf(noExerciseDelta, { battleUnitId: ENEMY, exercise: true }).breakCount).toBe(0);
  });

  it("UI-UT-ATR-050: 系列が値を返さない・合計が食い違う・失効で相殺されない・最大HPの固定が採用中の時点では内訳不明になり、基本と実効は持つ", () => {
    // 1. 差分の`before`が手元の値と食い違う（以降は系列が値を返さない）
    const broken = new Scenario([unit(ALLY, "ALLY")]);
    const grant = broken.grant(ALLY, { instanceId: "ei-a", definitionId: "ACT_A" });
    broken.stat(ALLY, "attack", 999, 1100, grant);
    expect(statOf(detailOf(broken), "attack")).toEqual({
      field: "attack",
      base: 1000,
      effective: 1100,
      breakdownUnknown: true,
      contributions: [],
    });

    // 2. 基本と内訳の合計が状態の値と食い違う（`before`を持たない差分は状態にだけ効き、
    //    系列には畳まれない）
    const mismatch = new Scenario([unit(ALLY, "ALLY")]);
    const grantM = mismatch.grant(ALLY, { instanceId: "ei-a", definitionId: "ACT_A" });
    mismatch.stat(ALLY, "attack", 1000, 1100, grantM);
    mismatch.change("OTHER", { units: { [ALLY]: { combatStats: { attack: { after: 1150 } } } } });
    expect(statOf(detailOf(mismatch), "attack")).toEqual({
      field: "attack",
      base: 1000,
      effective: 1150,
      breakdownUnknown: true,
      contributions: [],
    });

    // 3. 最大HPを固定する効果がある間にバフが失効し、ステータス変化が出ない
    const pinned = new Scenario([unit(ALLY, "ALLY")]);
    const buff = pinned.grant(ALLY, { instanceId: "ei-buff", definitionId: "ACT_HP_UP" });
    pinned.stat(ALLY, "maximumHp", 1000, 1200, buff);
    const pin = pinned.grant(ALLY, {
      instanceId: "ei-pin",
      definitionId: "ACT_HP_SET",
      effectKind: "MODIFY_RESOURCE_CAPACITY",
    });
    pinned.stat(ALLY, "maximumHp", 1200, 1500, pin);
    pinned.end(ALLY, "ei-buff");
    // 固定の要約が無くても（ADDとしても）、失効した効果に増加分が残るため内訳不明になる
    const addSummary: EffectLabelEffectSummary[] = [
      { effectActionDefinitionId: "ACT_HP_UP", kind: "APPLY_STAT_MOD" },
      {
        effectActionDefinitionId: "ACT_HP_SET",
        kind: "MODIFY_RESOURCE_CAPACITY",
        resource: "HP",
        operation: "ADD",
      },
    ];
    expect(statOf(detailOf(pinned, { effects: addSummary }), "maximumHp")).toMatchObject({
      base: 1000,
      effective: 1500,
      breakdownUnknown: true,
      contributions: [],
    });
    expect(statOf(detailOf(pinned, { effects: addSummary }), "maximumHp").delta).toBeUndefined();
  });

  it("UI-UT-ATR-055: 最大HPを固定する効果が採用中なら付与順によらず最大HPが内訳不明になり、最大AP+1では内訳が出る", () => {
    const summaries = (operation: string, resource = "HP"): EffectLabelEffectSummary[] => [
      { effectActionDefinitionId: "ACT_HP_UP", kind: "APPLY_STAT_MOD", stat: "MAXIMUM_HP" },
      {
        effectActionDefinitionId: "ACT_CAPACITY",
        kind: "MODIFY_RESOURCE_CAPACITY",
        resource,
        operation,
      },
    ];
    const capacity = {
      instanceId: "ei-cap",
      definitionId: "ACT_CAPACITY",
      effectKind: "MODIFY_RESOURCE_CAPACITY",
    };
    const buff = { instanceId: "ei-buff", definitionId: "ACT_HP_UP" };

    // バフ→固定
    const buffThenSet = new Scenario([unit(ALLY, "ALLY")]);
    buffThenSet.stat(ALLY, "maximumHp", 1000, 1200, buffThenSet.grant(ALLY, buff));
    buffThenSet.stat(ALLY, "maximumHp", 1200, 1500, buffThenSet.grant(ALLY, capacity));
    // 固定→バフ（上書きされたバフの付与ではステータス変化が出ない）
    const setThenBuff = new Scenario([unit(ALLY, "ALLY")]);
    setThenBuff.stat(ALLY, "maximumHp", 1000, 1500, setThenBuff.grant(ALLY, capacity));
    setThenBuff.grant(ALLY, buff);

    for (const scenario of [buffThenSet, setThenBuff]) {
      const maximumHp = statOf(detailOf(scenario, { effects: summaries("SET") }), "maximumHp");
      expect(maximumHp).toMatchObject({
        base: 1000,
        effective: 1500,
        breakdownUnknown: true,
        contributions: [],
      });
      // 攻撃力など他の項目は内訳を持つ
      expect(statOf(detailOf(scenario, { effects: summaries("SET") }), "attack")).toMatchObject({
        breakdownUnknown: false,
      });
    }

    // 最大AP+1（AP・ADD）が採用中でも最大HPの内訳は出る
    const apAdd = new Scenario([unit(ALLY, "ALLY")]);
    apAdd.stat(ALLY, "maximumHp", 1000, 1200, apAdd.grant(ALLY, buff));
    apAdd.grant(ALLY, capacity);
    const withAp = statOf(detailOf(apAdd, { effects: summaries("ADD", "AP") }), "maximumHp");
    expect(withAp).toMatchObject({ breakdownUnknown: false, delta: 200 });
    expect(breakdownOf(withAp)).toEqual({ "ei-buff": 200 });
  });

  it("UI-UT-ATR-056: 要約が分類項目を持たない・要約が無い・種類が分からない採用中の効果があるときの最大HPの扱い", () => {
    const build = (capacityKind: string | null) => {
      const scenario = new Scenario([unit(ALLY, "ALLY")]);
      scenario.stat(
        ALLY,
        "maximumHp",
        1000,
        1200,
        scenario.grant(ALLY, { instanceId: "ei-buff", definitionId: "ACT_HP_UP" }),
      );
      scenario.grant(ALLY, {
        instanceId: "ei-x",
        definitionId: "ACT_X",
        effectKind: capacityKind,
      });
      return scenario;
    };
    const unknownOf = (scenario: Scenario, effects?: readonly EffectLabelEffectSummary[]) =>
      statOf(detailOf(scenario, effects !== undefined ? { effects } : {}), "maximumHp")
        .breakdownUnknown;

    // 要約が`resource`・`operation`を持たない（追加前のAPI）
    expect(
      unknownOf(build("MODIFY_RESOURCE_CAPACITY"), [
        { effectActionDefinitionId: "ACT_X", kind: "MODIFY_RESOURCE_CAPACITY" },
      ]),
    ).toBe(true);
    // 要約一覧が無く、`EFFECT_APPLIED`の種類が`MODIFY_RESOURCE_CAPACITY`
    expect(unknownOf(build("MODIFY_RESOURCE_CAPACITY"))).toBe(true);
    // 要約一覧はあるが定義IDが引けず、`EFFECT_APPLIED`の種類が`MODIFY_RESOURCE_CAPACITY`
    expect(unknownOf(build("MODIFY_RESOURCE_CAPACITY"), [])).toBe(true);
    // 要約も`EFFECT_APPLIED`の種類も無い
    expect(unknownOf(build(null))).toBe(true);
    // 要約が無くても`EFFECT_APPLIED`の種類が`APPLY_STAT_MOD`なら内訳は出る
    expect(unknownOf(build("APPLY_STAT_MOD"))).toBe(false);
  });

  it("UI-UT-ATR-058: 最大HPの固定中に付与された補正が採用中の間は、固定の失効後も最大HPが内訳不明になり、それらが外れると内訳が戻る", () => {
    const summaries: EffectLabelEffectSummary[] = [
      { effectActionDefinitionId: "ACT_HP_UP", kind: "APPLY_STAT_MOD", stat: "MAXIMUM_HP" },
      { effectActionDefinitionId: "ACT_HP_DOWN", kind: "APPLY_STAT_MOD", stat: "MAXIMUM_HP" },
      { effectActionDefinitionId: "ACT_ATK_UP", kind: "APPLY_STAT_MOD", stat: "ATTACK" },
      { effectActionDefinitionId: "ACT_GUARD", kind: "APPLY_DAMAGE_MOD" },
      {
        effectActionDefinitionId: "ACT_HP_SET",
        kind: "MODIFY_RESOURCE_CAPACITY",
        resource: "HP",
        operation: "SET",
      },
    ];
    const scenario = new Scenario([unit(ALLY, "ALLY")]);
    const buff = scenario.grant(ALLY, { instanceId: "ei-200", definitionId: "ACT_HP_UP" });
    scenario.stat(ALLY, "maximumHp", 1000, 1200, buff);
    const pin = scenario.grant(ALLY, {
      instanceId: "ei-pin",
      definitionId: "ACT_HP_SET",
      effectKind: "MODIFY_RESOURCE_CAPACITY",
    });
    scenario.stat(ALLY, "maximumHp", 1200, 1500, pin);
    // 固定中の付与は最大HPを変えず、ステータス変化が出ない
    scenario.grant(ALLY, { instanceId: "ei-up", definitionId: "ACT_HP_UP" });
    scenario.grant(ALLY, {
      instanceId: "ei-down",
      definitionId: "ACT_HP_DOWN",
      category: "DEBUFF",
    });
    // 最大HPを変えない効果は固定中に付いても内訳を妨げない
    scenario.grant(ALLY, {
      instanceId: "ei-guard",
      definitionId: "ACT_GUARD",
      effectKind: "APPLY_DAMAGE_MOD",
    });
    const atk = scenario.grant(ALLY, { instanceId: "ei-atk", definitionId: "ACT_ATK_UP" });
    scenario.stat(ALLY, "attack", 1000, 1100, atk);
    const pinEnd = scenario.end(ALLY, "ei-pin");
    const afterPin = scenario.stat(ALLY, "maximumHp", 1500, 1200, pinEnd, "EFFECT_EXPIRED");

    const atPinEnd = detailOf(scenario, { version: afterPin, effects: summaries });
    // +100と−100が打ち消しあい、合計は実効値と一致するが、内訳はそれらを含められない
    expect(statOf(atPinEnd, "maximumHp")).toMatchObject({
      base: 1000,
      effective: 1200,
      breakdownUnknown: true,
      contributions: [],
    });
    expect(breakdownOf(statOf(atPinEnd, "attack"))).toEqual({ "ei-atk": 100 });
    // 内訳不明の項目がある時点では「ステータス以外の効果」を判定しない
    expect(atPinEnd.effects.every((row) => !row.nonStat)).toBe(true);

    // 固定が外れた後の失効は実際に最大HPを変える（1200→1100→1200）。失効の差分は
    // 付与の差分が隠れていたインスタンスへ帰属し、それぞれ−100・+100が残る
    const upEnd = scenario.end(ALLY, "ei-up");
    const afterUpEnd = scenario.stat(ALLY, "maximumHp", 1200, 1100, upEnd, "EFFECT_EXPIRED");
    expect(
      statOf(detailOf(scenario, { version: afterUpEnd, effects: summaries }), "maximumHp"),
    ).toMatchObject({ effective: 1100, breakdownUnknown: true });
    const downEnd = scenario.end(ALLY, "ei-down");
    const lastEnd = scenario.stat(ALLY, "maximumHp", 1100, 1200, downEnd, "EFFECT_EXPIRED");
    // 固定中に付与された最大HPの補正が両方外れると、残差が打ち消しあい内訳が戻る
    const restored = statOf(
      detailOf(scenario, { version: lastEnd, effects: summaries }),
      "maximumHp",
    );
    expect(restored).toMatchObject({ effective: 1200, breakdownUnknown: false, delta: 200 });
    expect(breakdownOf(restored)).toEqual({ "ei-200": 200 });
  });

  it("UI-UT-ATR-059: 固定中に付与された最大HPのADDは固定の結果に加算されて差分が記録されるため、固定が外れた後は内訳を持つ", () => {
    const summaries: EffectLabelEffectSummary[] = [
      {
        effectActionDefinitionId: "ACT_HP_SET",
        kind: "MODIFY_RESOURCE_CAPACITY",
        resource: "HP",
        operation: "SET",
      },
      {
        effectActionDefinitionId: "ACT_HP_ADD",
        kind: "MODIFY_RESOURCE_CAPACITY",
        resource: "HP",
        operation: "ADD",
      },
    ];
    const capacity = { effectKind: "MODIFY_RESOURCE_CAPACITY" };
    const scenario = new Scenario([unit(ALLY, "ALLY")]);
    const pin = scenario.grant(ALLY, {
      instanceId: "ei-pin",
      definitionId: "ACT_HP_SET",
      ...capacity,
    });
    scenario.stat(ALLY, "maximumHp", 1000, 1500, pin);
    // R-ACTN-03: ADDはSETの結果に加算される
    const add = scenario.grant(ALLY, {
      instanceId: "ei-add",
      definitionId: "ACT_HP_ADD",
      ...capacity,
    });
    const afterAdd = scenario.stat(ALLY, "maximumHp", 1500, 1600, add);
    const pinEnd = scenario.end(ALLY, "ei-pin");
    const afterPinEnd = scenario.stat(ALLY, "maximumHp", 1600, 1100, pinEnd, "EFFECT_EXPIRED");

    // 固定が採用中の間は付与順で内訳が変わるため不明
    expect(
      statOf(detailOf(scenario, { version: afterAdd, effects: summaries }), "maximumHp"),
    ).toMatchObject({ effective: 1600, breakdownUnknown: true });
    const restored = statOf(
      detailOf(scenario, { version: afterPinEnd, effects: summaries }),
      "maximumHp",
    );
    expect(restored).toMatchObject({ effective: 1100, breakdownUnknown: false, delta: 100 });
    expect(breakdownOf(restored)).toEqual({ "ei-add": 100 });
  });

  it("UI-UT-ATR-051: 会心率・属性ボーナス・会心ダメージを状態と同じパーセントポイントのまま扱い、演習の比率と混ぜない", () => {
    const scenario = new Scenario([unit(ALLY, "ALLY"), unit(ENEMY, "ENEMY")]);
    const buff = scenario.grant(ENEMY, { instanceId: "ei-crit", definitionId: "ACT_CRIT" });
    scenario.stat(ENEMY, "criticalRate", 20, 35, buff);
    // 演習の`baseCombatStats`は比率で届く
    scenario.change("UNIT_BROKEN", {
      units: { [ENEMY]: { baseCombatStats: { criticalRate: { before: 0.2, after: 0.3 } } } },
      exercise: { breakCount: { before: 0, after: 1 } },
    });

    const detail = detailOf(scenario, { battleUnitId: ENEMY, exercise: true });

    expect(statOf(detail, "criticalRate")).toMatchObject({
      base: 20,
      effective: 35,
      delta: 15,
      breakdownUnknown: false,
    });
    expect(breakdownOf(statOf(detail, "criticalRate"))).toEqual({ "ei-crit": 15 });
    expect(statOf(detail, "affinityBonus")).toMatchObject({ base: 25, effective: 25 });
    expect(statOf(detail, "criticalDamageBonus")).toMatchObject({ base: 50, effective: 50 });
  });

  it("UI-UT-ATR-052: 効果の行が効果・マーカー・チャージごとに区分・名前・付与元・残り時間またはスタック数・次点・チャージの状態・ステータス以外の効果を持つ", () => {
    const scenario = new Scenario([
      unit(ALLY, "ALLY", {
        markers: [
          {
            markerInstanceId: "mk-1",
            markerId: "MARKER_STIGMA",
            sourceUnitId: ENEMY,
            stackCount: 3,
            stackMax: 9,
          },
        ],
        charge: {
          skillDefinitionId: "SKL_CHARGE",
          startedActionId: "B:action:1",
          status: "RELEASE_READY",
        },
      }),
      unit(ENEMY, "ENEMY"),
    ]);
    const buff = scenario.grant(ALLY, {
      instanceId: "ei-buff",
      definitionId: "ACT_BUFF",
      sourceUnitId: ALLY_2,
      duration: { unit: "TURN", remaining: 2 },
    });
    scenario.stat(ALLY, "attack", 1000, 1200, buff);
    scenario.grant(ALLY, {
      instanceId: "ei-guard",
      definitionId: "ACT_GUARD",
      sourceSide: "ALLY",
      effectKind: "APPLY_DAMAGE_MOD",
    });
    scenario.grant(ALLY, {
      instanceId: "ei-weak",
      definitionId: "ACT_WEAK",
      sourceUnitId: ENEMY,
      category: "DEBUFF",
      isEffective: false,
      stackMode: "NON_STACKING",
      duration: { unit: "ACTION", remaining: 1 },
    });

    const detail = detailOf(scenario);

    expect(detail.effects).toEqual([
      {
        key: "effect:ei-buff",
        kind: "BUFF",
        label: "ACT_BUFF",
        source: "味方B",
        remaining: "2T",
        ineffective: false,
        nonStat: false,
      },
      {
        key: "effect:ei-guard",
        kind: "BUFF",
        label: "ACT_GUARD",
        source: "メモリー（味方）",
        ineffective: false,
        nonStat: true,
      },
      {
        key: "effect:ei-weak",
        kind: "DEBUFF",
        label: "ACT_WEAK",
        source: "敵C",
        remaining: "1行動",
        ineffective: true,
        // 次点は採用中でないのでステータス以外の効果としない
        nonStat: false,
      },
      {
        key: "marker:mk-1",
        kind: "MARKER",
        label: "MARKER_STIGMA",
        source: "敵C",
        remaining: "×3",
        ineffective: false,
        nonStat: false,
      },
      {
        key: "charge",
        kind: "CHARGE",
        label: "SKL_CHARGE",
        chargeStatus: "RELEASE_READY",
        ineffective: false,
        nonStat: false,
      },
    ]);

    // 解決器があれば効果・チャージを表示名で表し、論理名を別に持つ。マーカーはIDのまま
    const labeled = detailOf(scenario, { labeled: true });
    const buffRow = labeled.effects.find((row) => row.key === "effect:ei-buff");
    expect(buffRow?.logicalName).toBe("ACT_BUFF");
    expect(buffRow?.label).not.toBe("ACT_BUFF");
    expect(labeled.effects.find((row) => row.key === "charge")?.logicalName).toBe("SKL_CHARGE");
    expect(labeled.effects.find((row) => row.key === "marker:mk-1")).toMatchObject({
      label: "MARKER_STIGMA",
    });
    expect(labeled.effects.find((row) => row.key === "marker:mk-1")?.logicalName).toBeUndefined();
    const attack = statOf(labeled, "attack");
    expect(attack.contributions).toEqual([
      expect.objectContaining({ kind: "EFFECT", key: "ei-buff", logicalName: "ACT_BUFF" }),
    ]);

    // 内訳不明の項目がある時点では、ステータス以外の効果を判定しない
    scenario.change("OTHER", {
      units: { [ALLY]: { combatStats: { defense: { before: 1, after: 2 } } } },
    });
    expect(detailOf(scenario).effects.every((row) => !row.nonStat)).toBe(true);
  });

  it("UI-UT-ATR-057: ヘッダーがHPの現在値・最大値とシールドの合計を持ち、何も付いていなければ効果の行は空", () => {
    const scenario = new Scenario([
      unit(ALLY, "ALLY", {
        hp: { current: 640, maximum: 1000 },
        shields: { physical: 100, energy: 20, untyped: 3 },
      }),
    ]);

    const detail = detailOf(scenario);

    expect(detail).toMatchObject({
      battleUnitId: ALLY,
      displayName: "【先駆】味方A",
      side: "ALLY",
      hp: { current: 640, maximum: 1000 },
      shield: 123,
      effects: [],
    });
    expect(detail.breakCount).toBeUndefined();
  });

  it("UI-UT-ATR-053: 総力戦で途中から出撃したユニットの基本がaddedUnitsの要素の値になる", () => {
    const scenario = new Scenario([unit(ALLY, "ALLY")]);
    scenario.change("FORMATION_DEPLOYED", {
      addedUnits: [
        unit(LATE, "ALLY", {
          combatStats: { ...BASE_STATS, attack: 777 },
          hp: { current: 3000, maximum: 3000 },
        }),
      ],
    });
    const buff = scenario.grant(LATE, { instanceId: "ei-late", definitionId: "ACT_LATE" });
    scenario.stat(LATE, "attack", 777, 877, buff);

    const detail = detailOf(scenario, { battleUnitId: LATE });

    expect(statOf(detail, "attack")).toMatchObject({ base: 777, effective: 877, delta: 100 });
    expect(breakdownOf(statOf(detail, "attack"))).toEqual({ "ei-late": 100 });
    expect(statOf(detail, "maximumHp")).toMatchObject({ base: 3000, effective: 3000 });
  });
});
