import { describe, expect, it } from "vitest";
import {
  memoryEffectActionClosure,
  unexecutedEffectActionIds,
} from "../../../testing/production-unit/definition-closure.js";
import {
  type MemoryGrant,
  mirroredForEnemyDeclaration,
  observeMemory,
  observeMemoryEffectRemoval,
  observeMemoryGrants,
  observeMemoryTurnStarts,
} from "../../../testing/production-unit/memory-manifestation.js";
import { PRODUCTION_CATALOG_DIR } from "../../../testing/production-unit/skill-behaviour.js";
import { loadProductionSnapshot } from "../../../testing/fixtures/index.js";
import { runProductionPartyBattle } from "../../../testing/scenario/run-production-battle.js";

/**
 * `MEM_TRUE_TO_MYSELF`（私らしく）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 効果1は**ターン開始時**に発動し、前衛へ「次に受ける被ダメージ-5%」を付与する。効果2は戦闘開始時に
 * 発動し、右列後衛へ「状態異常を1つ無効にする」バフを付与する。どちらも期限を持たず、消費でだけ失効する。
 *
 * 表は全EffectAction IDを文字列リテラルで持つため、production全ID網羅監査
 * （`UT-AUDIT-UNITCOV-001`）の照合対象になる。
 */

const MEMORY_DEFINITION_ID = "MEM_TRUE_TO_MYSELF";

/** 戦闘開始時に発現する効果（EffectAction ID順）。盤面は`MEMORY_SLOTS`の6スロット×両陣営。 */
const EXPECTED_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_TRUE_TO_MYSELF_BACK_RIGHT_STATUS_IMMUNITY",
    unitIds: ["ally:BACK_RIGHT"],
    magnitude: 0,
    timeLimit: null,
    consumption: { kind: "STATUS_BLOCKED", maxCount: 1 },
    sourceSide: "ALLY",
  },
];

/** ターン開始ごとに発現する効果。 */
const EXPECTED_TURN_START_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_TRUE_TO_MYSELF_FRONT_DMG_DOWN",
    // ターン開始時の観測は付与した順に並ぶ。Memoryの既定順は前衛中央から始まる（R-TGT-02）。
    unitIds: ["ally:FRONT_CENTER", "ally:FRONT_LEFT", "ally:FRONT_RIGHT"],
    magnitude: -0.05,
    damageMod: { direction: "INCOMING", damageType: null },
    timeLimit: null,
    consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
    sourceSide: "ALLY",
  },
];

describe("production Catalog MEM_TRUE_TO_MYSELF (私らしく)", () => {
  it("IT-MEM-TRUE-TO-MYSELF-001 [R-MEM-01]: every BattleStarted EffectAction manifests on exactly the declared slots with the declared magnitude when the ALLY side brings the Memory", () => {
    const observed = observeMemory(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.grants).toEqual(EXPECTED_GRANTS);
    // 当たったスロットが少ない行では`count`や`filters`の退行が`unitIds`に現れないため、宣言も固定する。
    expect(observed.targetSelections).toEqual([
      {
        triggeredEffectIndex: 0,
        kind: "SELECT",
        side: "ALLY",
        count: "ALL",
        filters: [{ kind: "POSITION_ROW", row: "FRONT" }],
      },
      {
        triggeredEffectIndex: 1,
        kind: "SELECT",
        side: "ALLY",
        count: "ALL",
        filters: [
          { kind: "POSITION_ROW", row: "BACK" },
          { kind: "POSITION_COLUMN", column: "RIGHT" },
        ],
      },
    ]);
    expect(observed.actionOrder).toEqual([
      { triggeredEffectIndex: 1, actionIds: ["ACT_MEM_TRUE_TO_MYSELF_BACK_RIGHT_STATUS_IMMUNITY"] },
    ]);
    expect(observed.triggeredOrder).toEqual([`${MEMORY_DEFINITION_ID}#1`]);
    expect(observed.markers).toEqual([]);
  });

  it("IT-MEM-TRUE-TO-MYSELF-002 (R-MEM-04): the same Memory declared by the ENEMY side lands on the mirrored slots and records ENEMY as the source side, never a granter unit", () => {
    expect(observeMemoryGrants(MEMORY_DEFINITION_ID, "ENEMY")).toEqual(
      mirroredForEnemyDeclaration(EXPECTED_GRANTS),
    );
    const [firstTurn] = observeMemoryTurnStarts(MEMORY_DEFINITION_ID, "ENEMY", 1).turnStarts;
    expect(firstTurn?.grants).toEqual(mirroredForEnemyDeclaration(EXPECTED_TURN_START_GRANTS));
  });

  it("IT-MEM-TRUE-TO-MYSELF-003: every EffectAction this Memory declares was actually executed", () => {
    const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [], [MEMORY_DEFINITION_ID]);
    expect(
      unexecutedEffectActionIds(
        memoryEffectActionClosure(snapshot, MEMORY_DEFINITION_ID),
        new Set([
          ...observeMemory(MEMORY_DEFINITION_ID, "ALLY").executedActionIds,
          ...observeMemoryTurnStarts(MEMORY_DEFINITION_ID, "ALLY", 1).turnStarts.flatMap(
            (turn) => turn.executedActionIds,
          ),
        ]),
      ),
    ).toEqual([]);
  });

  it("IT-MEM-TRUE-TO-MYSELF-004 (R-MEM-05): no memory-granted effect is removed by an unlimited BUFF/DEBUFF REMOVE_EFFECTS", () => {
    const observed = observeMemoryEffectRemoval(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.heldBefore).toEqual(
      EXPECTED_GRANTS.map((grant) => grant.effectActionDefinitionId),
    );
    expect(observed.removed).toEqual([]);
    expect(observed.heldAfter).toEqual(observed.heldBefore);
  });

  it("IT-MEM-TRUE-TO-MYSELF-005 [R-MEM-01] (R-MEM-01): the TurnStarted effect is re-granted every turn while the BattleStarted one never repeats", () => {
    const { turnStarts } = observeMemoryTurnStarts(MEMORY_DEFINITION_ID, "ALLY", 2);
    expect(turnStarts.map((turn) => turn.turnNumber)).toEqual([1, 2]);
    for (const turn of turnStarts) {
      expect(turn.grants).toEqual(EXPECTED_TURN_START_GRANTS);
      expect(turn.triggeredOrder).toEqual([`${MEMORY_DEFINITION_ID}#0`]);
    }
  });

  it("IT-MEM-TRUE-TO-MYSELF-006 (R-EFF-07): the back-right ally rejects exactly one status ailment in a real battle, then the immunity is spent", () => {
    const run = (allyMemories: readonly string[]) =>
      runProductionPartyBattle(
        PRODUCTION_CATALOG_DIR,
        {
          ally: ["UNIT_JUNKA_CHILDHOOD"],
          enemy: ["UNIT_DOROTHEA_GRACE"],
          allyMemories,
          allyPositions: [{ column: 2, row: "REAR" }],
        },
        { turnLimit: 1 },
      ).events;
    const stun = "ACT_DOROTHEA_GRACE_AS1_STUN";

    const guarded = run([MEMORY_DEFINITION_ID]);
    const rejections = guarded.filter((event) => event.type === "EFFECT_APPLICATION_REJECTED");
    expect(rejections.map((event) => event.details)).toEqual([
      expect.objectContaining({
        battleUnitId: "ally:1",
        effectActionDefinitionId: stun,
        reason: "IMMUNITY",
      }),
    ]);
    expect(
      guarded.filter((event) => event.type === "EFFECT_EXPIRED").map((event) => event.details),
    ).toContainEqual(
      expect.objectContaining({
        battleUnitId: "ally:1",
        effectActionDefinitionId: "ACT_MEM_TRUE_TO_MYSELF_BACK_RIGHT_STATUS_IMMUNITY",
        reason: "CONSUMPTION",
      }),
    );

    // Memoryが無ければ同じ気絶がそのまま付く。
    expect(
      run([])
        .filter((event) => event.type === "EFFECT_APPLIED")
        .map((event) => event.details),
    ).toContainEqual(
      expect.objectContaining({ targetUnitId: "ally:1", effectActionDefinitionId: stun }),
    );
  });
});
