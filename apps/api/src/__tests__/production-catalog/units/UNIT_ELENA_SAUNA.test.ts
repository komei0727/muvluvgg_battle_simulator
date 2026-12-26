import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../../domain/battle/model/battle-unit.js";
import { createSkillDefinitionId } from "../../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../../domain/shared/event-ids.js";
import { createBattleId } from "../../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, unitFrom } from "../../../testing/fixtures/index.js";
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
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * `UNIT_ELENA_SAUNA`（【ととのう頑張り屋】エレーナ・パステルコワ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」、Issue #920）。
 *
 * 「湯上り」は自身へ付ける解除不可のMarker（1個まで、期限なし）で表し、PSの15%軽減を子として
 * 連動させる（R-EFF-09）。「自身以外解除不可」は、Markerが敵の`REMOVE_EFFECTS`の対象外で
 * あることと、本人のAS1の`REMOVE_MARKER`（dispellableを見ない）で表す。
 */

const UNIT_DEFINITION_ID = "UNIT_ELENA_SAUNA";
const YUAGARI = "MARKER_ELENA_SAUNA_YUAGARI";

/** 実Catalogのバフ全解除（`UNIT_SENKA_CHRISTMAS` PS2）。15%軽減が残るかを見る。 */
const BUFF_REMOVER_UNIT_ID = "UNIT_SENKA_CHRISTMAS";
const BUFF_REMOVAL = "ACT_SENKA_CHRISTMAS_PS2_REMOVE_BUFF";

/** 敵側の「他の味方が攻撃される前」PS（`SKL_EVIE_ECO_PS1`、かばう）。攻撃前観測の有無を見る。 */
const GUARD_UNIT_ID = "UNIT_EVIE_ECO";
const GUARD_PASSIVE = "SKL_EVIE_ECO_PS1";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  UNIT_DEFINITION_ID,
  BUFF_REMOVER_UNIT_ID,
  GUARD_UNIT_ID,
]);

/** PSが付ける「湯上り」と15%軽減（同じスキル使用で付与した親子）。 */
const WITH_YUAGARI: readonly PrecedingAction[] = [
  { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_YUAGARI_MARKER", target: "SELF" },
  {
    effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_SELF_GUARD",
    target: "SELF",
    withPrevious: true,
  },
];

const SELF_GUARD = {
  unitId: SUBJECT_ID,
  effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_SELF_GUARD",
  magnitude: -0.15,
} as const;

/**
 * 対象選択がHP割合（現在HP÷最大HP）で決まることを、現在HPの順位と逆転させて見る。
 * - 敵: 中央列前 3000/10000（30%）が最も低い。後列 2500/5000（50%）は現在HPなら最も低い
 * - 味方: 後列 3000/20000（15%）が最も低い。左列前 2000/10000（20%）は現在HPなら最も低い
 * 右列前にも敵を置き、中央列前に隣接する3体（後・左・右）から上→左→右の順で2体だけ選ばれる
 * ことを見る（敵盤面では後列が上、R-TGT-04）。
 */
const LOW_HP_BOARD: BoardOverrides = {
  allies: [
    { id: "ally:front", position: { column: "LEFT", row: "FRONT" }, state: { currentHp: 2000 } },
    {
      id: "ally:back",
      position: { column: "CENTER", row: "BACK" },
      combatStats: { maximumHp: 20000 },
      state: { currentHp: 3000 },
    },
  ],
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

const ALLIES = [SUBJECT_ID, "ally:front", "ally:back"] as const;
const ENEMIES = ["enemy:front", "enemy:left", "enemy:back"] as const;

function rowGuard(unitId: string) {
  return {
    unitId,
    effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD",
    magnitude: -0.675,
    consumption: { kind: "INCOMING_HIT", maxCount: 3 },
  } as const;
}

const PS1_TRIGGER = turnStarted({ turnNumber: 1 });

/** (SKL_ID, 原文の該当句, 前提盤面, 期待する振る舞い)。 */
const BEHAVIOURS: readonly SkillBehaviourCase[] = [
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_EX",
    intent:
      "味方全体に対し、5ヒットまで被ダメージを50%減少させる効果を付与する。さらに味方全体に2行動の間、行動時に威力15でHPを回復する効果を付与し、敵全体に2行動の間、攻撃力15%の継続ダメージを与える",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_EX", actionType: "EX" },
    expected: {
      actions: [
        ...ALLIES.map((unitId) => ({
          effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_GUARD",
          targets: [unitId],
        })),
        ...ALLIES.map((unitId) => ({
          effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_REGEN",
          targets: [unitId],
        })),
        ...ENEMIES.map((unitId) => ({
          effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_DOT",
          targets: [unitId],
        })),
      ],
      effectsApplied: [
        ...ALLIES.flatMap((unitId) => [
          {
            unitId,
            effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_GUARD",
            magnitude: -0.5,
            consumption: { kind: "INCOMING_HIT", maxCount: 5 },
          },
          {
            unitId,
            effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_REGEN",
            magnitude: 0.15,
            timeLimit: { unit: "ACTION", count: 2 },
          },
        ]),
        // 使用者の攻撃力1000×15% = 150
        ...ENEMIES.map((unitId) => ({
          unitId,
          effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_DOT",
          magnitude: 150,
          timeLimit: { unit: "ACTION", count: 2 },
        })),
      ],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS1",
    intent:
      "自身のHPを威力55で回復する。自身が「湯上り」状態の場合、「湯上り」を解除する（15%軽減も同時に解除される）",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS1" },
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS1_HEAL", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS1_REMOVE_YUAGARI", targets: [SUBJECT_ID] },
      ],
      // 1000×0.55 = 550
      hpDeltas: { [SUBJECT_ID]: 550 },
      effectsRemoved: [SELF_GUARD],
      markersRemoved: [{ unitId: SUBJECT_ID, markerId: YUAGARI, stackCount: 1 }],
      resources: AS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_AS1", remaining: 2 }],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS1",
    intent: "(湯上りなし): 「湯上り」状態でなければ回復だけを行う",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS1" },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS1_HEAL", targets: [SUBJECT_ID] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS1_REMOVE_YUAGARI",
          resultKind: "SKIPPED",
          targets: [SUBJECT_ID],
        },
      ],
      hpDeltas: { [SUBJECT_ID]: 550 },
      resources: AS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_AS1", remaining: 2 }],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS2",
    intent:
      "(湯上りなし): 最もHP割合が低い敵単体に威力156でEN攻撃し、最もHP割合の低い味方単体に与えたダメージ×200%分のシールドを与える。さらに対象に隣接する敵2体に威力50でEN攻撃する。「湯上り」状態ではない場合、自身のHPを最大HP×10%回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS2" },
    board: LOW_HP_BOARD,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_SHIELD", targets: ["ally:back"] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_ADJACENT_DAMAGE",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_ADJACENT_DAMAGE",
          targets: ["enemy:left"],
        },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_HEAL", targets: [SUBJECT_ID] },
      ],
      // 主対象 (1000-500)×1.56 = 780、隣接 (1000-500)×0.5 = 250、回復 10000×10% = 1000
      hpDeltas: {
        "enemy:front": -780,
        "enemy:back": -250,
        "enemy:left": -250,
        [SUBJECT_ID]: 1000,
      },
      // 主対象へのダメージ780×200% = 1560（隣接2体への分は含めない）
      effectsApplied: [
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_SHIELD",
          magnitude: 1560,
        },
      ],
      resources: AS_RESOURCES,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_AS2", remaining: 1 }],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS2",
    intent: "(湯上り): 自身が「湯上り」状態の場合、回復の代わりに自身のEXゲージを1加算する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS2" },
    board: LOW_HP_BOARD,
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_SHIELD", targets: ["ally:back"] },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_ADJACENT_DAMAGE",
          targets: ["enemy:back"],
        },
        {
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_ADJACENT_DAMAGE",
          targets: ["enemy:left"],
        },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_EX_GAUGE_UP", targets: [SUBJECT_ID] },
      ],
      hpDeltas: { "enemy:front": -780, "enemy:back": -250, "enemy:left": -250 },
      effectsApplied: [
        {
          unitId: "ally:back",
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS2_SHIELD",
          magnitude: 1560,
        },
      ],
      resources: AS_RESOURCES_WITH_EX_UP,
      cooldowns: [{ unitId: SUBJECT_ID, skillDefinitionId: "SKL_ELENA_SAUNA_AS2", remaining: 1 }],
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS3",
    intent:
      "(湯上りなし): 「湯上り」状態ではない場合、最もHP割合が低い敵単体に対して威力212でEN攻撃し、自身のHPを最大HP×10%回復する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS3" },
    board: LOW_HP_BOARD,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS3_DAMAGE", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS3_HEAL", targets: [SUBJECT_ID] },
      ],
      // (1000-500)×2.12 = 1060
      hpDeltas: { "enemy:front": -1060, [SUBJECT_ID]: 1000 },
      resources: AS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_AS3",
    intent:
      "(湯上り): 自身が「湯上り」状態の場合、最もHP割合が低い敵単体に対し2行動の間、攻撃力×15%の継続ダメージを与え、自身のEXゲージを1加算する",
    use: { kind: "ACTIVE", skillDefinitionId: "SKL_ELENA_SAUNA_AS3" },
    board: LOW_HP_BOARD,
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS3_DOT", targets: ["enemy:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_AS3_EX_GAUGE_UP", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [
        {
          unitId: "enemy:front",
          effectActionDefinitionId: "ACT_ELENA_SAUNA_AS3_DOT",
          magnitude: 150,
          timeLimit: { unit: "ACTION", count: 2 },
        },
      ],
      resources: AS_RESOURCES_WITH_EX_UP,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_PS1",
    intent:
      "ターン開始時に発動。後列優先で味方横一列に対し、3ヒットまで被ダメージを67.5%減少させる効果を付与する。さらに自身のHPが60%以上の場合、自身に対し「湯上り」（自身以外解除不可）と、被ダメージを15%減少させる効果を付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_PS1", trigger: PS1_TRIGGER },
    board: { subject: { state: { currentHp: 6000 } } },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: ["ally:back"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_YUAGARI_MARKER", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_SELF_GUARD", targets: [SUBJECT_ID] },
      ],
      effectsApplied: [SELF_GUARD, rowGuard("ally:back")],
      markers: [{ unitId: SUBJECT_ID, markerId: YUAGARI, stackCount: 1 }],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_PS1",
    intent: "(後列なし): 後列に味方がいなければ前列の横一列に付与する",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_PS1", trigger: PS1_TRIGGER },
    board: {
      allies: [
        { id: "ally:front", position: { column: "LEFT", row: "FRONT" } },
        { id: "ally:right", position: { column: "RIGHT", row: "FRONT" } },
      ],
    },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: [SUBJECT_ID] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: ["ally:front"] },
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: ["ally:right"] },
      ],
      effectsApplied: [rowGuard(SUBJECT_ID), rowGuard("ally:front"), rowGuard("ally:right")],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_PS1",
    intent: "(HP60%未満): 自身のHPが60%未満なら「湯上り」と15%軽減は付与しない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_PS1", trigger: PS1_TRIGGER },
    board: { subject: { state: { currentHp: 5999 } } },
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: ["ally:back"] },
      ],
      effectsApplied: [rowGuard("ally:back")],
      resources: PS_RESOURCES,
    },
  },
  {
    skillDefinitionId: "SKL_ELENA_SAUNA_PS1",
    intent: "(湯上り所持): 既に「湯上り」状態なら「湯上り」も15%軽減も付け直さない",
    use: { kind: "PASSIVE", skillDefinitionId: "SKL_ELENA_SAUNA_PS1", trigger: PS1_TRIGGER },
    board: { subject: { state: { currentHp: 6000 } } },
    precedingActions: WITH_YUAGARI,
    expected: {
      actions: [
        { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", targets: ["ally:back"] },
      ],
      effectsApplied: [rowGuard("ally:back")],
      resources: PS_RESOURCES,
    },
  },
];

const unitIn = (units: readonly BattleUnit[], id: string) =>
  units.find((unit) => unit.battleUnitId === id)!;

describe("production Catalog UNIT_ELENA_SAUNA (【ととのう頑張り屋】エレーナ・パステルコワ)", () => {
  it.each(BEHAVIOURS)(
    "IT-UNIT-ELENA-SAUNA-001: $skillDefinitionId — $intent",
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

  it("IT-UNIT-ELENA-SAUNA-002: the table covers exactly the Skills the production UnitDefinition declares", () => {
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

  it("IT-UNIT-ELENA-SAUNA-003: every EffectAction reachable from this unit was actually executed by the table above", () => {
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

  it("IT-UNIT-ELENA-SAUNA-004 [R-ACT-02]: AS1はHPが60%以上だと使われず、宣言順で次のAS2が選ばれる", () => {
    const select = (currentHp: number) =>
      selectedActiveSkill({
        snapshot,
        unitDefinitionId: UNIT_DEFINITION_ID,
        board: { subject: { state: { currentHp } } },
      });
    expect(select(5999)).toBe("SKL_ELENA_SAUNA_AS1");
    expect(select(6000)).toBe("SKL_ELENA_SAUNA_AS2");
  });

  it("IT-UNIT-ELENA-SAUNA-005 [R-DMG-04, R-EFF-05]: 原文に「重複可」の無いPSの67.5%軽減は、重ねてもEXの50%軽減・自身の15%軽減と並んでも、最も強い67.5%の1つ分しか効かない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const strike = (units: readonly BattleUnit[], battleId: string) =>
      observeLifecycleDamageProbe({
        definitions: board.definitions,
        units,
        attackerUnitId: "enemy:front",
        targetUnitId: "ally:front",
        hitCount: 1,
        battleId,
      });

    const twice = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", target: "ALLY" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", target: "ALLY" },
    ]);
    const stacked = strike(twice, "B_ELENA_SAUNA_ROW_GUARD_TWICE");
    expect(stacked.calculated.incomingDamageMultiplier).toBeCloseTo(0.325, 10);
    // 条件なしの被ヒット消費は保持する全インスタンスを減らす（R-EFF-07）。再付与分は使い切った分を
    // 積み増さず、残り回数を3へ戻すのと同じ結果になる。
    expect(
      stacked.consumptions.map(({ effectActionDefinitionId, before, after }) => ({
        effectActionDefinitionId,
        before,
        after,
      })),
    ).toEqual([
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", before: 3, after: 2 },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", before: 3, after: 2 },
    ]);

    const withEx = applyPrecedingActions(board, [
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_ROW_GUARD", target: "ALLY" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_EX_GUARD", target: "ALLY" },
      { effectActionDefinitionId: "ACT_ELENA_SAUNA_PS1_SELF_GUARD", target: "ALLY" },
    ]);
    expect(
      strike(withEx, "B_ELENA_SAUNA_ROW_GUARD_WITH_EX").calculated.incomingDamageMultiplier,
    ).toBeCloseTo(0.325, 10);
  });

  it("IT-UNIT-ELENA-SAUNA-006 [R-EFF-09]: 「湯上り」と15%軽減は敵のバフ解除では消えない", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID);
    const held = applyPrecedingActions(board, WITH_YUAGARI);
    const dispelled = applyPrecedingActions({ ...board, units: held }, [
      { effectActionDefinitionId: BUFF_REMOVAL, target: "SELF" },
    ]);
    const subject = unitIn(dispelled, SUBJECT_ID);
    expect(subject.markers.grants.map((marker) => marker.markerId)).toEqual([YUAGARI]);
    expect(subject.appliedEffects.map((effect) => effect.effectActionDefinitionId)).toEqual([
      "ACT_ELENA_SAUNA_PS1_SELF_GUARD",
    ]);
  });
  it("IT-UNIT-ELENA-SAUNA-007 [R-ATM-02, R-ATM-03, R-INT-02]: AS3は分岐の両腕を構造的に見るため、湯上り側（継続ダメージの付与だけ）でも攻撃を含むスキルとして扱われ、敵の攻撃前PSが発動する", () => {
    const board = productionBoard(snapshot, UNIT_DEFINITION_ID, {
      enemies: [
        {
          id: "enemy:front",
          position: { column: "CENTER", row: "FRONT" },
          state: { currentHp: 3000 },
        },
        {
          id: "enemy:left",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: GUARD_UNIT_ID,
        },
      ],
    });
    const as3 = board.definitions.skillDefinitions.get(
      createSkillDefinitionId("SKL_ELENA_SAUNA_AS3"),
    )!;
    const useAs3 = (units: readonly BattleUnit[], battleId: string) => {
      const recorder = new EventRecorder(createBattleId(battleId));
      const result = resolveSkillUse(
        unitIn(units, SUBJECT_ID),
        as3,
        "AS",
        "AS",
        units,
        board.definitions,
        noMissNoCrit(),
        recorder,
        1,
        0,
        createActionId(`${battleId}:action:1`),
        recorder.nextResolutionScopeId(),
      );
      const events = recorder.getEvents();
      return {
        units: result.units,
        isAttack: events
          .filter((event) => event.eventType === "SkillUseStarting")
          .map((event) => (event.payload as { isAttack: boolean }).isAttack),
        attacked: events
          .filter((event) => event.eventType === "UnitBeingAttacked")
          .flatMap((event) => event.targetUnitIds),
        passives: events
          .filter((event) => event.eventType === "PassiveActivated")
          .map((event) => (event.payload as { skillDefinitionId: string }).skillDefinitionId),
      };
    };

    const dotsOn = (units: readonly BattleUnit[], id: string) =>
      unitIn(units, id)
        .appliedEffects.map((effect) => effect.effectActionDefinitionId)
        .filter((definitionId) => definitionId === "ACT_ELENA_SAUNA_AS3_DOT");
    const hpOf = (units: readonly BattleUnit[], id: string) => unitIn(units, id).currentHp;

    const plain = useAs3(board.units, "B_ELENA_SAUNA_AS3_PLAIN");
    const yuagari = useAs3(applyPrecedingActions(board, WITH_YUAGARI), "B_ELENA_SAUNA_AS3_YUAGARI");
    for (const used of [plain, yuagari]) {
      expect(used.isAttack).toEqual([true]);
      expect(used.attacked).toEqual(["enemy:front"]);
      expect(used.passives).toEqual([GUARD_PASSIVE]);
      expect(unitIn(used.units, "enemy:left").currentPp).toBe(3);
    }

    // 通常側: 威力212の攻撃（(1000-500)×2.12 = 1060）はかばったエヴィが50%ガードして受ける（530）。
    expect(hpOf(plain.units, "enemy:left")).toBe(5000 - 530);
    expect(hpOf(plain.units, "enemy:front")).toBe(3000);
    // 湯上り側: 攻撃しない分岐の継続ダメージは、かばったエヴィの引き寄せ先へ付く（R-INT-02）。
    // 付与だけで直接のダメージは無いため、誰もHPを失わない。
    expect(dotsOn(yuagari.units, "enemy:front")).toEqual([]);
    expect(dotsOn(yuagari.units, "enemy:left")).toEqual(["ACT_ELENA_SAUNA_AS3_DOT"]);
    expect(hpOf(yuagari.units, "enemy:left")).toBe(5000);
    expect(hpOf(yuagari.units, "enemy:front")).toBe(3000);
  });
});
