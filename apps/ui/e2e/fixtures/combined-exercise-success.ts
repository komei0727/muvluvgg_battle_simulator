import { CATALOG_REVISION } from "./catalog.js";

// Regression fixture: 味方2編成の複合戦術演習（`DETAILED`実行）の成功レスポンス。
// 編成1は1ターン目に取り巻きを倒してボスを1回ブレイクし、5ターンの上限で撤退する。
// 編成2は編成1と同じユニットの再登場（2回目）として6ターン目に出撃し、7ターン目に全滅する。
//
// apps/ui/src/test/fixtures/combined-exercise-success.jsonと違い、catalog.tsの定義へ合わせて
// 手書きする。値はvisual-regression.spec.tsのLinux専用baselineへ写るため、生成fixtureの
// 再生成で動かないようにする。イベントは筋書きに要る種別だけを持つ。
const FRONT_LEFT = { column: 0, row: "FRONT" } as const;
const REAR_CENTER = { column: 1, row: "REAR" } as const;

const NO_SHIELDS = { physical: 0, energy: 0, untyped: 0 };

const unitState = (
  battleUnitId: string,
  unitDefinitionId: string,
  side: "ALLY" | "ENEMY",
  formationNumber: number,
  hp: { readonly current: number; readonly maximum: number },
  combatStatus: "ACTIVE" | "DEFEATED" | "WITHDRAWN" = "ACTIVE",
) => ({
  battleUnitId,
  unitDefinitionId,
  side,
  formationPosition: battleUnitId === "enemy:2" ? REAR_CENTER : FRONT_LEFT,
  coordinate:
    side === "ALLY" ? { x: 0, y: 2 } : battleUnitId === "enemy:2" ? { x: 1, y: 0 } : { x: 0, y: 1 },
  combatStatus,
  hp,
  resources: {
    ap: { current: 0, maximum: 1 },
    pp: { current: 0, maximum: 3 },
    extraGauge: { current: 0, maximum: 100 },
  },
  combatStats: {
    attack: 1000,
    defense: 10,
    criticalRate: 10,
    actionSpeed: 100,
    affinityBonus: 25,
    criticalDamageBonus: 50,
  },
  shields: NO_SHIELDS,
  subUnits: [],
  effects: [],
  cooldowns: [],
  markers: [],
  formationNumber,
});

const STAGES = [
  {
    formationNumber: 1,
    startTurn: 1,
    endTurn: 5,
    endReason: "TURN_LIMIT_REACHED",
    score: 1500,
    breakCount: 1,
  },
  {
    formationNumber: 2,
    startTurn: 6,
    endTurn: 7,
    endReason: "DEFEATED",
    score: 600,
    breakCount: 0,
  },
];

interface EventSpec {
  readonly type: string;
  readonly turnNumber: number;
  readonly details: Readonly<Record<string, unknown>>;
  /** ある場合だけ状態版を1つ進める。 */
  readonly delta?: Readonly<Record<string, unknown>>;
  readonly targetUnitIds?: readonly string[];
  /** 行動の中のイベントだけが持つ（行動ID・スキル使用ID・行動者）。 */
  readonly action?: { readonly id: string; readonly actor: string };
}

/** 1体の行動1回分。`hits`の対象は先頭から順に命中する。 */
function attack(
  turnNumber: number,
  id: string,
  actor: string,
  skillDefinitionId: string,
  hits: readonly {
    readonly target: string;
    readonly damage: number;
    readonly hpBefore: number;
    readonly after: readonly EventSpec[];
  }[],
): readonly EventSpec[] {
  const action = { id, actor };
  return [
    {
      type: "ACTION_STARTED",
      turnNumber,
      action,
      details: { actorUnitId: actor, reservedActionType: "AS", effectiveActionType: "AS" },
    },
    { type: "SKILL_USE_STARTED", turnNumber, action, details: { skillDefinitionId } },
    {
      type: "TARGETS_SELECTED",
      turnNumber,
      action,
      targetUnitIds: hits.map((hit) => hit.target),
      details: {},
    },
    ...hits.flatMap(({ target, damage, hpBefore, after }) => {
      const hitPointDamage = Math.min(damage, hpBefore);
      return [
        {
          type: "DAMAGE_APPLIED",
          turnNumber,
          action,
          targetUnitIds: [target],
          details: {
            targetUnitId: target,
            hitIndex: 1,
            skillType: "AS",
            calculatedDamage: damage,
            typedShieldAbsorbed: 0,
            untypedShieldAbsorbed: 0,
            subUnitAbsorbed: 0,
            hitPointDamage,
            hpBefore,
            hpAfter: hpBefore - hitPointDamage,
          },
          delta: {
            units: { [target]: { hp: { before: hpBefore, after: hpBefore - hitPointDamage } } },
          },
        },
        // 命中に続くスコア加算・ブレイク・撃破も、同じ行動の中で起こる。
        ...after.map((spec) => ({ ...spec, action })),
      ];
    }),
    {
      type: "SKILL_USE_COMPLETED",
      turnNumber,
      action,
      details: { skillDefinitionId },
    },
    { type: "ACTION_COMPLETED", turnNumber, action, details: { actorUnitId: actor } },
  ];
}

function defeated(turnNumber: number, unitId: string): EventSpec {
  return {
    type: "UNIT_DEFEATED",
    turnNumber,
    targetUnitIds: [unitId],
    details: { unitId },
    delta: { units: { [unitId]: { combatStatus: { before: "ACTIVE", after: "DEFEATED" } } } },
  };
}

function scored(turnNumber: number, amount: number, before: number): EventSpec {
  return {
    type: "EXERCISE_SCORE_ACCUMULATED",
    turnNumber,
    targetUnitIds: ["enemy:2"],
    details: { targetUnitId: "enemy:2", amount, totalScore: before + amount },
    delta: { exercise: { totalScore: { before, after: before + amount } } },
  };
}

function turnStarted(turnNumber: number): EventSpec {
  return {
    type: "TURN_STARTED",
    turnNumber,
    details: { turnNumber },
    delta: { battle: { turnNumber: { before: turnNumber - 1, after: turnNumber } } },
  };
}

const SPECS: readonly EventSpec[] = [
  {
    type: "BATTLE_STARTED",
    turnNumber: 0,
    details: { turnLimit: 10, allySlotCount: 1, enemySlotCount: 2 },
    delta: { battle: { battleStatus: { before: "READY", after: "RUNNING" } } },
  },
  turnStarted(1),
  ...attack(1, "act-1", "ally:1", "SKL_ALLY_AS", [
    { target: "enemy:1", damage: 1500, hpBefore: 1000, after: [defeated(1, "enemy:1")] },
    {
      target: "enemy:2",
      damage: 1500,
      hpBefore: 1200,
      after: [
        scored(1, 1500, 0),
        {
          type: "UNIT_BROKEN",
          turnNumber: 1,
          targetUnitIds: ["enemy:2"],
          details: {
            unitId: "enemy:2",
            breakNumber: 1,
            turnNumber: 1,
            totalScore: 1500,
            sourceUnitId: "ally:1",
            formationNumber: 1,
            overkillDamage: 300,
          },
          delta: { exercise: { breakCount: { before: 0, after: 1 } } },
        },
        {
          type: "UNIT_REVIVED",
          turnNumber: 1,
          targetUnitIds: ["enemy:2"],
          details: { unitId: "enemy:2", breakNumber: 1, hpAfter: 1440 },
          delta: {
            units: {
              "enemy:2": {
                hp: { before: 0, after: 1440 },
                hpMaximum: { before: 1200, after: 1440 },
              },
            },
          },
        },
      ],
    },
  ]),
  turnStarted(2),
  turnStarted(3),
  turnStarted(4),
  turnStarted(5),
  {
    type: "FORMATION_ENDED",
    turnNumber: 5,
    details: {
      formationNumber: 1,
      endReason: "TURN_LIMIT_REACHED",
      startTurn: 1,
      endTurn: 5,
      score: 1500,
      withdrawnUnitIds: ["ally:1"],
    },
    delta: { units: { "ally:1": { combatStatus: { before: "ACTIVE", after: "WITHDRAWN" } } } },
  },
  {
    type: "FORMATION_DEPLOYED",
    turnNumber: 6,
    details: { side: "ALLY", formationNumber: 2, turnNumber: 6, battleUnitIds: ["ally:2"] },
    delta: {
      addedUnits: [unitState("ally:2", "UNIT_ALLY_A", "ALLY", 2, { current: 500, maximum: 500 })],
      formations: { ally: { activeFormationNumber: { before: 1, after: 2 } } },
    },
  },
  turnStarted(6),
  ...attack(6, "act-2", "ally:2", "SKL_ALLY_AS", [
    { target: "enemy:2", damage: 600, hpBefore: 1440, after: [scored(6, 600, 1500)] },
  ]),
  turnStarted(7),
  ...attack(7, "act-3", "enemy:2", "SKL_CEX_BOSS_AS", [
    { target: "ally:2", damage: 800, hpBefore: 500, after: [defeated(7, "ally:2")] },
  ]),
  {
    type: "FORMATION_DEFEATED",
    turnNumber: 7,
    details: { side: "ALLY", formationNumber: 2, turnNumber: 7, remainingReserveCount: 0 },
    delta: { formations: { ally: { defeatedCount: { before: 0, after: 1 } } } },
  },
  {
    type: "BATTLE_COMPLETED",
    turnNumber: 7,
    details: {
      completionReason: "ALLY_DEFEATED",
      completedTurn: 7,
      totalScore: 2100,
      breakCount: 1,
      stages: STAGES,
    },
    delta: { battle: { battleStatus: { before: "RUNNING", after: "COMPLETED" } } },
  },
];

function buildLog() {
  let stateVersion = 0;
  const stateTransitions: Record<string, unknown>[] = [];
  const events = SPECS.map(({ type, turnNumber, details, delta, targetUnitIds, action }, index) => {
    const sequence = index + 1;
    const stateVersionBefore = stateVersion;
    if (delta !== undefined) {
      stateVersion += 1;
      stateTransitions.push({
        causedBySequence: sequence,
        stateVersionBefore,
        stateVersionAfter: stateVersion,
        delta,
      });
    }
    return {
      sequence,
      type,
      category: "FACT",
      turnNumber,
      cycleNumber: turnNumber === 0 ? 0 : 1,
      rootSequence: sequence,
      targetUnitIds: targetUnitIds ?? [],
      details,
      stateVersionBefore,
      stateVersionAfter: stateVersion,
      ...(delta !== undefined ? { stateTransitionIndex: stateTransitions.length - 1 } : {}),
      ...(action !== undefined
        ? { actionId: action.id, skillUseId: `${action.id}:skill`, sourceUnitId: action.actor }
        : {}),
    };
  });
  return { events, stateTransitions, stateVersion };
}

const { events, stateTransitions, stateVersion } = buildLog();

const rosterEntry = (
  battleUnitId: string,
  unitDefinitionId: string,
  side: "ALLY" | "ENEMY",
  formationNumber: number,
  appearanceNumber: number,
) => ({
  battleUnitId,
  unitDefinitionId,
  side,
  formationNumber,
  formationPosition: battleUnitId === "enemy:2" ? REAR_CENTER : FRONT_LEFT,
  appearanceNumber,
  boss: battleUnitId === "enemy:2",
});

const formations = (activeFormationNumber: number, defeatedCount: number) => ({
  ally: { formationCount: 2, activeFormationNumber, defeatedCount },
  enemy: { formationCount: 1, activeFormationNumber: 1, defeatedCount: 0 },
});

export const combinedExerciseSuccessFixture = {
  schemaVersion: 1,
  battleId: "combined-exercise-e2e-001",
  catalogRevision: CATALOG_REVISION,
  encounterId: "ENC_E2E_ACTIVE",
  result: {
    completionReason: "ALLY_DEFEATED",
    completedTurn: 7,
    totalScore: 2100,
    breakCount: 1,
    breaks: [
      {
        breakNumber: 1,
        turnNumber: 1,
        cumulativeScoreAtBreak: 1500,
        formationNumber: 1,
        overkillDamage: 300,
        sourceUnitDefinitionId: "UNIT_ALLY_A",
      },
    ],
    stages: STAGES,
    escortDefeats: [
      {
        battleUnitId: "enemy:1",
        unitDefinitionId: "UNIT_CEX_ESCORT",
        turnNumber: 1,
        formationNumber: 1,
      },
    ],
  },
  // 1番目の編成だけを含む（10_API設計.md「CombinedExerciseResponse」）。
  initialState: {
    stateVersion: 0,
    battleStatus: "READY",
    turnNumber: 0,
    cycleNumber: 0,
    units: [
      unitState("ally:1", "UNIT_ALLY_A", "ALLY", 1, { current: 1000, maximum: 1000 }),
      unitState("enemy:1", "UNIT_CEX_ESCORT", "ENEMY", 1, { current: 1000, maximum: 1000 }),
      unitState("enemy:2", "UNIT_CEX_BOSS", "ENEMY", 1, { current: 1200, maximum: 1200 }),
    ],
    actionQueue: [],
    formations: formations(1, 0),
  },
  unitRoster: [
    rosterEntry("ally:1", "UNIT_ALLY_A", "ALLY", 1, 1),
    rosterEntry("ally:2", "UNIT_ALLY_A", "ALLY", 2, 2),
    rosterEntry("enemy:1", "UNIT_CEX_ESCORT", "ENEMY", 1, 1),
    rosterEntry("enemy:2", "UNIT_CEX_BOSS", "ENEMY", 1, 1),
  ],
  unitSummaries: [
    {
      battleUnitId: "ally:1",
      side: "ALLY",
      damageDealt: 3000,
      damageTaken: 0,
      healingDone: 0,
      finalHp: 1000,
      maximumHp: 1000,
      combatStatus: "WITHDRAWN",
      formationNumber: 1,
    },
    {
      battleUnitId: "ally:2",
      side: "ALLY",
      damageDealt: 600,
      damageTaken: 800,
      healingDone: 0,
      finalHp: 0,
      maximumHp: 500,
      combatStatus: "DEFEATED",
      formationNumber: 2,
    },
    {
      battleUnitId: "enemy:1",
      side: "ENEMY",
      damageDealt: 0,
      damageTaken: 1500,
      healingDone: 0,
      finalHp: 0,
      maximumHp: 1000,
      combatStatus: "DEFEATED",
      formationNumber: 1,
    },
    {
      battleUnitId: "enemy:2",
      side: "ENEMY",
      damageDealt: 800,
      damageTaken: 2100,
      healingDone: 0,
      finalHp: 840,
      maximumHp: 1440,
      combatStatus: "ACTIVE",
      formationNumber: 1,
    },
  ],
  events,
  stateTransitions,
  finalState: {
    stateVersion,
    battleStatus: "COMPLETED",
    turnNumber: 7,
    cycleNumber: 1,
    units: [
      unitState("ally:1", "UNIT_ALLY_A", "ALLY", 1, { current: 1000, maximum: 1000 }, "WITHDRAWN"),
      unitState("ally:2", "UNIT_ALLY_A", "ALLY", 2, { current: 0, maximum: 500 }, "DEFEATED"),
      unitState(
        "enemy:1",
        "UNIT_CEX_ESCORT",
        "ENEMY",
        1,
        { current: 0, maximum: 1000 },
        "DEFEATED",
      ),
      unitState("enemy:2", "UNIT_CEX_BOSS", "ENEMY", 1, { current: 840, maximum: 1440 }),
    ],
    actionQueue: [],
    formations: formations(2, 1),
  },
};
