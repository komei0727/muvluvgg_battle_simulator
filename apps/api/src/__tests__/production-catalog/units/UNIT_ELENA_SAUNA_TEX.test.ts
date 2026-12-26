import { describe, expect, it } from "vitest";
import { resolveBreak } from "../../../domain/battle/effects/break-resolution-service.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { ExerciseRuntime } from "../../../domain/battle/model/exercise-runtime.js";
import { loadProductionSnapshot, seedRecorder, unitFrom } from "../../../testing/fixtures/index.js";
import { observeLifecycleDamageProbe } from "../../../testing/production-unit/damage-probe.js";
import {
  unexecutedEffectActionIds,
  unitEffectActionClosure,
} from "../../../testing/production-unit/definition-closure.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  collectedExecutedActionIds,
  observeSkillUse,
  productionBoard,
  resetExecutedActionIds,
  selectedActiveSkill,
  type BoardOverrides,
  type PrecedingAction,
  type SkillBehaviourCase,
} from "../../../testing/production-unit/skill-behaviour.js";
import { turnStarted } from "../../../testing/production-unit/trigger-events.js";

/**
 * `UNIT_ELENA_SAUNA_TEX`（【ととのう頑張り屋】エレーナ・パステルコワ・戦術演習版）のユニット単位
 * production結合テスト（`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 戦術演習の敵専用（`category: EXERCISE_ENEMY`、R-TEX-11）。プレイアブル版 `UNIT_ELENA_SAUNA`
 * との差分は、Lv200固定のステータスと、AS2・AS3の「湯上り」でない側の自己回復が最大HP×10%から
 * 最大HP×0.5%になる点だけである（自身のHP60%の判定は据え置き）。
 *
 * 演習敵は単騎（Q-TEX-01）のため、盤面に味方を置かない。「味方全体」「味方横一列」「HP割合が
 * 最も低い味方」はいずれも自身になる。
 */

const UNIT_DEFINITION_ID = "UNIT_ELENA_SAUNA_TEX";
const YUAGARI = "MARKER_ELENA_SAUNA_TEX_YUAGARI";

/** 実Catalogのバフ全解除（`UNIT_SENKA_CHRISTMAS` PS2）。15%軽減が残るかを見る。 */
const BUFF_REMOVER_UNIT_ID = "UNIT_SENKA_CHRISTMAS";
const BUFF_REMOVAL = "ACT_SENKA_CHRISTMAS_PS2_REMOVE_BUFF";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  BUFF_REMOVER_UNIT_ID,
]);

const SOLO: BoardOverrides = { allies: [] };

/** PSが付ける「湯上り」と15%軽減（同じスキル使用で付与した親子）。 */
const WITH_YUAGARI: readonly PrecedingAction[] = [
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_YUAGARI_MARKER", target: "SELF" },
  {
    effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD",
    target: "SELF",
    withPrevious: true,
  },
];

const SELF_GUARD = {
  unitId: SUBJECT_ID,
  effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD",
  magnitude: -0.15,
} as const;

const ROW_GUARD = {
  unitId: SUBJECT_ID,
  effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD",
  magnitude: -0.675,
  consumption: { kind: "INCOMING_HIT", maxCount: 3 },
} as const;

/**
 * HP割合が最も低い敵を中央列前（3000/10000 = 30%）にする。後列 2500/5000（50%）は現在HPなら
 * 最も低く、HP割合で選ぶことを見分ける。右列前にも敵を置き、中央列前に隣接する3体（後・左・右）
 * から上→左→右の順で2体だけ選ばれることを見る（敵盤面では後列が上、R-TGT-04）。
 */
const LOW_HP_BOARD: BoardOverrides = {
  allies: [],
  enemies: [
    { id: "enemy:left", position: { column: "LEFT", row: "FRONT" } },
    { id: "enemy:front", position: { column: "CENTER", row: "FRONT" }, state: { currentHp: 3000 } },
    { id: "enemy:right", position: { column: "RIGHT", row: "FRONT" } },
    {
      id: "enemy:back",
      position: { column: "CENTER", row: "BACK" },
      combatStats: { maximumHp: 5000 },
      state: { currentHp: 2500 },
    },
  ],
};

const AS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 1 },
] as const;
/** 湯上り状態: ASの使用による+1に、スキル効果の+1が加わる。 */
const AS_RESOURCES_WITH_EX_UP = [
  { unitId: SUBJECT_ID, resource: "AP", delta: -1 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
] as const;

const PS_RESOURCES = [
  { unitId: SUBJECT_ID, resource: "PP", delta: -2 },
  { unitId: SUBJECT_ID, resource: "EX_GAUGE", delta: 2 },
] as const;

const ENEMIES = ["enemy:front", "enemy:left", "enemy:back"] as const;

const AS2_ATTACKS = [
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_DAMAGE", targets: ["enemy:front"] },
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_SHIELD", targets: [SUBJECT_ID] },
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_ADJACENT_DAMAGE", targets: ["enemy:back"] },
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_ADJACENT_DAMAGE", targets: ["enemy:left"] },
] as const;

/** 主対象へのダメージ (1000-500)×1.56 = 780 の200% = 1560。単騎なので自身に付く。 */
const AS2_SHIELD = {
  unitId: SUBJECT_ID,
  effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_SHIELD",
  magnitude: 1560,
} as const;

const PS1_TRIGGER = turnStarted({ turnNumber: 1 });

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_EX",
    intent:
      "味方全体に対し、5ヒットまで被ダメージを50%減少させる効果を付与する。さらに味方全体に2行動の間、行動時に威力15でHPを回復する効果を付与し、敵全体に2行動の間、攻撃力15%の継続ダメージを与える",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_EX", actionType: "EX" },
    board: SOLO,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_GUARD", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_REGEN", targets: [SUBJECT_ID] },
        ...ENEMIES.map((unitId) => ({
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_DOT",
          targets: [unitId],
        })),
      ],
      effectsApplied: [
        {
          unitId: SUBJECT_ID,
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_GUARD",
          magnitude: -0.5,
          consumption: { kind: "INCOMING_HIT", maxCount: 5 },
        },
        {
          unitId: SUBJECT_ID,
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_REGEN",
          magnitude: 0.15,
          timeLimit: { unit: "ACTION", count: 2 },
        },
        // 使用者の攻撃力1000×15% = 150
        ...ENEMIES.map((unitId) => ({
          unitId,
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_DOT",
          magnitude: 150,
          timeLimit: { unit: "ACTION", count: 2 },
        })),
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1",
    intent:
      "自身のHPを威力55で回復する。自身が「湯上り」状態の場合、「湯上り」を解除する（15%軽減も同時に解除される）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1" },
    board: SOLO,
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS1_HEAL", targets: [SUBJECT_ID] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS1_REMOVE_YUAGARI",
          targets: [SUBJECT_ID],
        },
      ],
      // 1000×0.55 = 550
      hpDeltas: { [SUBJECT_ID]: 550 },
      effectsRemoved: [SELF_GUARD],
      markersRemoved: [{ unitId: SUBJECT_ID, markerId: YUAGARI, stackCount: 1 }],
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1",
    intent: "(湯上りなし): 「湯上り」状態でなければ回復だけを行う",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1" },
    board: SOLO,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS1_HEAL", targets: [SUBJECT_ID] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS1_REMOVE_YUAGARI",
          resultKind: "SKIPPED",
          targets: [SUBJECT_ID],
        },
      ],
      hpDeltas: { [SUBJECT_ID]: 550 },
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS1", remaining: 2 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2",
    intent:
      "(湯上りなし): 最もHP割合が低い敵単体に威力156でEN攻撃し、最もHP割合の低い味方単体に与えたダメージ×200%分のシールドを与える。さらに対象に隣接する敵2体に威力50でEN攻撃する。「湯上り」状態ではない場合、自身のHPを最大HP×0.5%回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2" },
    board: LOW_HP_BOARD,
    expected: {
      actions: [
        ...AS2_ATTACKS,
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_HEAL", targets: [SUBJECT_ID] },
      ],
      // 主対象 780、隣接 (1000-500)×0.5 = 250、回復 10000×0.5% = 50（プレイアブル版は10%）
      hpDeltas: {
        "enemy:front": -780,
        "enemy:back": -250,
        "enemy:left": -250,
        [SUBJECT_ID]: 50,
      },
      effectsApplied: [AS2_SHIELD],
      resources: AS_RESOURCES,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2",
    intent: "(湯上り): 自身が「湯上り」状態の場合、回復の代わりに自身のEXゲージを1加算する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2" },
    board: LOW_HP_BOARD,
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        ...AS2_ATTACKS,
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS2_EX_GAUGE_UP", targets: [SUBJECT_ID] },
      ],
      hpDeltas: { "enemy:front": -780, "enemy:back": -250, "enemy:left": -250 },
      effectsApplied: [AS2_SHIELD],
      resources: AS_RESOURCES_WITH_EX_UP,
      cooldowns: [
        { unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS2", remaining: 1 },
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS3",
    intent:
      "(湯上りなし): 「湯上り」状態ではない場合、最もHP割合が低い敵単体に対して威力212でEN攻撃し、自身のHPを最大HP×0.5%回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS3" },
    board: LOW_HP_BOARD,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS3_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS3_HEAL", targets: [SUBJECT_ID] },
      ],
      // (1000-500)×2.12 = 1060、回復 10000×0.5% = 50
      hpDeltas: { "enemy:front": -1060, [SUBJECT_ID]: 50 },
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS3",
    intent:
      "(湯上り): 自身が「湯上り」状態の場合、最もHP割合が低い敵単体に対し2行動の間、攻撃力×15%の継続ダメージを与え、自身のEXゲージを1加算する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_AS3" },
    board: LOW_HP_BOARD,
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS3_DOT", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS3_EX_GAUGE_UP", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_AS3_DOT",
          magnitude: 150,
          timeLimit: { unit: "ACTION", count: 2 },
        },
      ],
      resources: AS_RESOURCES_WITH_EX_UP,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1",
    intent:
      "ターン開始時に発動。後列優先で味方横一列に対し、3ヒットまで被ダメージを67.5%減少させる効果を付与する。さらに自身のHPが60%以上の場合、自身に対し「湯上り」（自身以外解除不可）と、被ダメージを15%減少させる効果を付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1", trigger: PS1_TRIGGER },
    board: { allies: [], subject: { state: { currentHp: 6000 } } },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", targets: [SUBJECT_ID] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_YUAGARI_MARKER",
          targets: [SUBJECT_ID],
        },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [ROW_GUARD, SELF_GUARD],
      markers: [{ unitId: SUBJECT_ID, markerId: YUAGARI, stackCount: 1 }],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1",
    intent: "(HP60%未満): 自身のHPが60%未満なら「湯上り」と15%軽減は付与しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1", trigger: PS1_TRIGGER },
    board: { allies: [], subject: { state: { currentHp: 5999 } } },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [ROW_GUARD],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1",
    intent: "(湯上り所持): 既に「湯上り」状態なら「湯上り」も15%軽減も付け直さない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_TEX_PS1", trigger: PS1_TRIGGER },
    board: { allies: [], subject: { state: { currentHp: 6000 } } },
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [ROW_GUARD],
      resources: PS_RESOURCES,
    },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

describe("production Catalog UNIT_ELENA_SAUNA_TEX (【ととのう頑張り屋】エレーナ・パステルコワ・戦術演習版)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-ELENA-SAUNA-TEX-001: $skillDefinitionId — $intent",
    ({ use, board, precedingActions, expected }) => {
      expect(
        observeSkillUse({
          snapshot,
          unitDefinitionId: UNIT_DEFINITION_ID,
          use,
          ...(board === undefined ? {} : { board }),
          ...(precedingActions === undefined ? {} : { precedingActions }),
        }),
      ).toEqual(expected);
    },
  );

  it("IT-UNIT-ELENA-SAUNA-TEX-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
    const unit = unitFrom(snapshot, UNIT_DEFINITION_ID);
    const declared = [
      ...unit.activeSkillDefinitionIds,
      ...unit.passiveSkillDefinitionIds,
      unit.extraSkillDefinitionId,
    ];
    expect([...new Set(BEHAVIOURS.map((entry) => entry.skillDefinitionId))].sort()).toEqual(
      [...declared].sort(),
    );
  });

  it("IT-UNIT-ELENA-SAUNA-TEX-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
    resetExecutedActionIds();
    for (const { use, board, precedingActions } of BEHAVIOURS) {
      observeSkillUse({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        use,
        ...(board === undefined ? {} : { board }),
        ...(precedingActions === undefined ? {} : { precedingActions }),
      });
    }
    expect(
      unexecutedEffectActionIds(
        unitEffectActionClosure(snapshot, UNIT_DEFINITION_ID),
        collectedExecutedActionIds(),
      ),
    ).toEqual([]);
  });

  it("IT-UNIT-ELENA-SAUNA-TEX-004 [R-ACT-02]: AS1はHPが60%以上だと使われず、宣言順で次のAS2が選ばれる", () => {
    const select = (currentHp: number) =>
      selectedActiveSkill({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        board: { allies: [], subject: { state: { currentHp } } },
      });
    expect(select(5999)).toBe("SKL_ELENA_SAUNA_TEX_AS1");
    expect(select(6000)).toBe("SKL_ELENA_SAUNA_TEX_AS2");
  });

  it("IT-UNIT-ELENA-SAUNA-TEX-005 [R-DMG-04, R-EFF-05]: 原文に「重複可」の無いPSの67.5%軽減は、重ねてもEXの50%軽減・自身の15%軽減と並んでも、最も強い67.5%の1つ分しか効かない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const strike = (units: readonly BattleUnit[], battleId: string) =>
      observeLifecycleDamageProbe({
        definitions: board.definitions,
        units,
        attackerUnitId: "enemy:front",
        targetUnitId: SUBJECT_ID,
        hitCount: 1,
        battleId,
      });

    const twice = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", target: "SELF" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", target: "SELF" },
    ]);
    expect(
      strike(twice, "B_ELENA_SAUNA_TEX_ROW_GUARD_TWICE").calculated.incomingDamageMultiplier,
    ).toBeCloseTo(0.325, 10);

    const withEx = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", target: "SELF" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_EX_GUARD", target: "SELF" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD", target: "SELF" },
    ]);
    expect(
      strike(withEx, "B_ELENA_SAUNA_TEX_ROW_GUARD_WITH_EX").calculated.incomingDamageMultiplier,
    ).toBeCloseTo(0.325, 10);
  });

  it("IT-UNIT-ELENA-SAUNA-TEX-006 [R-EFF-09]: 「湯上り」と15%軽減は敵のバフ解除では消えない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const held = applyPrecedingActions(board, WITH_YUAGARI);
    const dispelled = applyPrecedingActions({ ...board, units: held }, [
      { effectActionDefinitionId: BUFF_REMOVAL, target: "SELF" },
    ]);
    const subject = unitIn(dispelled, SUBJECT_ID);
    expect(subject.markers.grants.map((marker) => marker.markerId)).toEqual([YUAGARI]);
    expect(subject.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD",
    ]);
  });
  it("IT-UNIT-ELENA-SAUNA-TEX-007 [R-TEX-05]: 「湯上り」と15%軽減は解除不可なので、ブレイクからの復活後も残る。解除可能な67.5%軽減は復活で解除される", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, SOLO);
    const units = applyPrecedingActions(board, [
      ...WITH_YUAGARI,
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD", target: "SELF" },
    ]);
    const before = unitIn(units, SUBJECT_ID);
    expect(before.markers.grants.map((marker) => marker.markerId)).toEqual([YUAGARI]);
    expect(before.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD",
      "ACT_ELENA_SAUNA_TEX_PS1_ROW_GUARD",
    ]);

    const { recorder, rootEventId } = seedRecorder("B_ELENA_SAUNA_TEX_BREAK");
    const revived = unitIn(
      resolveBreak(
        {
          recorder,
          turnNumber: 1,
          cycleNumber: 0,
          resolutionScopeId: recorder.nextResolutionScopeId(),
          rootEventId,
          exercise: new ExerciseRuntime(board.subject.battleUnitId, board.subject.combatStats),
        },
        units,
        board.subject.battleUnitId,
        board.definitions.effectActions,
        rootEventId,
      ).units,
      SUBJECT_ID,
    );

    expect(recorder.getEvents().some((event) => event.eventType === "UnitRevived")).toBe(true);
    expect(revived.markers.grants.map((marker) => marker.markerId)).toEqual([YUAGARI]);
    expect(revived.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      "ACT_ELENA_SAUNA_TEX_PS1_SELF_GUARD",
    ]);
  });
});
