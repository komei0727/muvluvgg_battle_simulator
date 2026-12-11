import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { ExerciseRuntime } from "../../domain/battle/model/exercise-runtime.js";
import { resolveSkillUse } from "../../domain/battle/resolution/action-skill-use-resolver.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, skillFrom } from "../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";

/**
 * R-TEX-03 #9（Issue #948）: 戦術演習では、スキル内の「この攻撃で敵を倒した場合」の分岐が
 * ブレイクで成立する。ブレイクはスキル効果処理の後に解決される（R-TEX-03 #5）ため、
 * 「攻撃後に対象が生存していた場合」の分岐も同じ攻撃で成立する。
 *
 * 実Catalogの未改変定義を、演習（敵1体、R-TEX-01 #3）の`resolveSkillUse`へ通し、
 * 分岐の腕で適用されるEffectActionが実行されたかを観測する。
 */

const UNIT_IDS = [
  "UNIT_JUNKA_CHILDHOOD",
  "UNIT_MERU_FLATSPIN",
  "UNIT_HIIRO_LONEWOLF",
  "UNIT_DOROTHEA_GRACE",
] as const;

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, UNIT_IDS);

const ENEMY_ID = "enemy:front";

interface ExerciseUse {
  readonly unitDefinitionId: (typeof UNIT_IDS)[number];
  readonly skillDefinitionId: string;
  readonly actionType?: "AS" | "EX";
  /** 敵の残りHP。1なら初撃でHP0へ到達し、ブレイクを保留する。 */
  readonly enemyHp: number;
  /** 偽なら通常戦闘（演習ランタイムなし）で解決する。 */
  readonly exercise?: false;
}

function useSkill(options: ExerciseUse) {
  const board = productionBoard(snapshot, options.unitDefinitionId, {
    subject: { state: { currentExtraGauge: 10 } },
    enemies: [
      {
        id: ENEMY_ID,
        position: { column: "CENTER", row: "FRONT" },
        state: { currentHp: options.enemyHp },
      },
    ],
  });
  const enemy = board.units.find((unit) => unit.battleUnitId === ENEMY_ID)!;
  const actionType = options.actionType ?? "AS";
  const recorder = new EventRecorder(createBattleId("B_EXERCISE_BREAK_BRANCH"));
  const result = resolveSkillUse(
    board.subject,
    skillFrom(snapshot, options.skillDefinitionId),
    actionType,
    actionType,
    board.units,
    board.definitions,
    noMissNoCrit(),
    recorder,
    1,
    0,
    createActionId("B_EXERCISE_BREAK_BRANCH:action:1"),
    recorder.nextResolutionScopeId(),
    options.exercise === false ? undefined : new ExerciseRuntime(enemy.baseCombatStats),
  );
  const events = recorder.getEvents();
  return {
    executed: events
      .filter((event) => event.eventType === "EffectActionStarting")
      .map(
        (event) => (event.payload as { effectActionDefinitionId: string }).effectActionDefinitionId,
      ),
    eventTypes: events.map((event) => event.eventType),
    subject: result.units.find((unit) => unit.battleUnitId === SUBJECT_ID)!,
    enemy: result.units.find((unit) => unit.battleUnitId === ENEMY_ID)!,
  };
}

const apOf = (unit: BattleUnit) => unit.currentAp;

describe("R-TEX-03 #9: 戦術演習のブレイクで「この攻撃で倒した場合」の分岐が成立する（Issue #948）", () => {
  it("IT-R-TEX-03-002 [R-TEX-03]: 純夏AS2で敵をブレイクさせると、自身のAPを1回復する", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.executed).toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
    // AP4 − 消費1 + 回復1。
    expect(apOf(broken.subject)).toBe(4);
  });

  it("IT-R-TEX-03-003 [R-TEX-03]: 純夏AS2で敵がブレイクしなければ、APは回復しない", () => {
    const survived = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 5000,
    });
    expect(survived.eventTypes).not.toContain("UnitBroken");
    expect(survived.executed).not.toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
    expect(apOf(survived.subject)).toBe(3);
  });

  it("IT-R-TEX-03-004 [R-TEX-03, R-TEX-06]: 純夏AS1で敵をブレイクさせても、ブレイクは効果処理の後のため「倒れなかった場合」の追加攻撃とデバフは行われる", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS1",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.executed).toEqual(
      expect.arrayContaining([
        "ACT_JUNKA_CHILDHOOD_AS1_DAMAGE_EXTRA",
        "ACT_JUNKA_CHILDHOOD_AS1_DEBUFF",
      ]),
    );
  });

  it("IT-R-TEX-03-005 [R-TEX-03, R-TEX-06]: めるEXで敵をブレイクさせると、生存時の追加攻撃と撃破時のEXゲージ満タンの両方が起きる", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_MERU_FLATSPIN",
      skillDefinitionId: "SKL_MERU_FLATSPIN_EX",
      actionType: "EX",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.executed).toEqual(
      expect.arrayContaining([
        "ACT_MERU_FLATSPIN_EX_DAMAGE_EXTRA",
        "ACT_MERU_FLATSPIN_EX_GAUGE_FULL",
      ]),
    );
  });

  it("IT-R-TEX-03-006 [R-TEX-03]: 対象集合の撃破数で分岐するヒイロ(一匹狼)AS2も、ブレイクで自身のEXゲージを加算する", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_HIIRO_LONEWOLF",
      skillDefinitionId: "SKL_HIIRO_LONEWOLF_AS2",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.executed).toContain("ACT_HIIRO_LONEWOLF_AS2_EX_UP");
  });

  it("IT-R-TEX-03-007 [R-TEX-03]: ドロテアEXで敵をブレイクさせると、自身のAPを加算する", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_DOROTHEA_GRACE",
      skillDefinitionId: "SKL_DOROTHEA_GRACE_EX",
      actionType: "EX",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.executed).toContain("ACT_DOROTHEA_GRACE_EX_AP_UP");
  });

  it("IT-R-TEX-03-008 [R-TEX-03]: 通常戦闘での撃破／非撃破の分岐は変わらない（純夏AS2）", () => {
    const defeated = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 1,
      exercise: false,
    });
    expect(defeated.eventTypes).toContain("UnitDefeated");
    expect(defeated.executed).toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");

    const survived = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 5000,
      exercise: false,
    });
    expect(survived.executed).not.toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
  });
});
