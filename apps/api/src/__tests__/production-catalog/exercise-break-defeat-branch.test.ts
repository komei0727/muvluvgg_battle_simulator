import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { ExerciseRuntime } from "../../domain/battle/model/exercise-runtime.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { loadProductionSnapshot, noMissNoCrit, skillFrom } from "../../testing/fixtures/index.js";
import {
  BOARD_LIMITS,
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";
import { resolveSkillUse } from "../../testing/fixtures/indexed-resolution.js";

/**
 * R-TEX-03 #9（Issue #948）: 戦術演習では、スキル内の「この攻撃で敵を倒した場合」の分岐が
 * ブレイクで成立する。ブレイクはスキル効果処理の後に解決される（R-TEX-03 #5）ため、
 * 「攻撃後に対象が生存していた場合」の分岐も同じ攻撃で成立する。
 *
 * 実Catalogの未改変定義を、演習（敵1体、R-TEX-01 #3）の`resolveSkillUse`へ通し、
 * 分岐の腕のEffectActionが`APPLIED`で完了したことと、その結果（リソースの増加・効果の
 * 付与）を観測する。リソースの加算は上限で打ち止めると`SKIPPED`になり分岐の成否が
 * 観測できないため、対象リソースは上限未満から始める。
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
  /** 使用者の前提状態。既定はAP4（上限）・EXゲージ0。 */
  readonly subjectState?: Partial<BattleUnit>;
}

function useSkill(options: ExerciseUse) {
  const board = productionBoard(snapshot, options.unitDefinitionId, {
    subject: { state: { currentExtraGauge: 0, ...options.subjectState } },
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
    options.exercise === false
      ? undefined
      : new ExerciseRuntime(enemy.battleUnitId, enemy.baseCombatStats),
  );
  const events = recorder.getEvents();
  const payloadsOf = <T>(eventType: string) =>
    events.filter((event) => event.eventType === eventType).map((event) => event.payload as T);
  return {
    /** `APPLIED`で完了したEffectAction。`SKIPPED`（上限での打ち止め等）は含めない。 */
    applied: payloadsOf<{ effectActionDefinitionId: string; resultKind: string }>(
      "EffectActionCompleted",
    )
      .filter((payload) => payload.resultKind === "APPLIED")
      .map((payload) => payload.effectActionDefinitionId),
    effectsApplied: payloadsOf<{ effectActionDefinitionId: string; targetUnitId: string }>(
      "EffectApplied",
    ).map((payload) => `${payload.effectActionDefinitionId}@${payload.targetUnitId}`),
    /** 発動したPSと、そのPP消費で得たEXゲージ（R-ACT-03）。 */
    passives: payloadsOf<{ skillDefinitionId: string; exBefore: number; exAfter: number }>(
      "PassiveActivated",
    ).map((payload) => ({
      skillDefinitionId: payload.skillDefinitionId,
      exGained: payload.exAfter - payload.exBefore,
    })),
    eventTypes: events.map((event) => event.eventType),
    subject: result.units.find((unit) => unit.battleUnitId === SUBJECT_ID)!,
  };
}

describe("R-TEX-03 #9: 戦術演習のブレイクで「この攻撃で倒した場合」の分岐が成立する（Issue #948）", () => {
  it("IT-R-TEX-03-002 [R-TEX-03]: 純夏AS2で敵をブレイクさせると、自身のAPを1回復する", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.applied).toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
    // AP4 − 消費1 + 回復1。
    expect(broken.subject.currentAp).toBe(4);
  });

  it("IT-R-TEX-03-003 [R-TEX-03]: 純夏AS2で敵がブレイクしなければ、APは回復しない", () => {
    const survived = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 5000,
    });
    expect(survived.eventTypes).not.toContain("UnitBroken");
    expect(survived.applied).not.toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
    expect(survived.subject.currentAp).toBe(3);
  });

  it("IT-R-TEX-03-004 [R-TEX-03, R-TEX-06]: 純夏AS1で敵をブレイクさせても、ブレイクは効果処理の後のため「倒れなかった場合」の追加攻撃とデバフは行われる", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS1",
      enemyHp: 1,
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.applied).toEqual(
      expect.arrayContaining([
        "ACT_JUNKA_CHILDHOOD_AS1_DAMAGE_EXTRA",
        "ACT_JUNKA_CHILDHOOD_AS1_DEBUFF",
      ]),
    );
    // デバフは保留中の敵へ付与され、同じフェーズ末尾のブレイク解決で解除される（R-TEX-05 #2）。
    expect(broken.effectsApplied).toContain(`ACT_JUNKA_CHILDHOOD_AS1_DEBUFF@${ENEMY_ID}`);
  });

  it("IT-R-TEX-03-005 [R-TEX-03, R-TEX-06]: めるEXで敵をブレイクさせると、生存時の追加攻撃と撃破時のEXゲージ満タンの両方が起きる", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_MERU_FLATSPIN",
      skillDefinitionId: "SKL_MERU_FLATSPIN_EX",
      actionType: "EX",
      enemyHp: 1,
      subjectState: { currentExtraGauge: BOARD_LIMITS.maximumExtraGauge },
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.applied).toEqual(
      expect.arrayContaining([
        "ACT_MERU_FLATSPIN_EX_DAMAGE_EXTRA",
        "ACT_MERU_FLATSPIN_EX_GAUGE_FULL",
      ]),
    );
    // EXで全量を消費した0から、満タンへ戻る。
    expect(broken.subject.currentExtraGauge).toBe(BOARD_LIMITS.maximumExtraGauge);
  });

  it("IT-R-TEX-03-006 [R-TEX-03]: 対象集合の撃破数で分岐するヒイロ(一匹狼)AS2も、ブレイクで自身のEXゲージを加算する", () => {
    const use = (enemyHp: number) =>
      useSkill({
        unitDefinitionId: "UNIT_HIIRO_LONEWOLF",
        skillDefinitionId: "SKL_HIIRO_LONEWOLF_AS2",
        enemyHp,
      });
    const broken = use(1);
    const survived = use(5000);
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.applied).toContain("ACT_HIIRO_LONEWOLF_AS2_EX_UP");
    expect(survived.applied).not.toContain("ACT_HIIRO_LONEWOLF_AS2_EX_UP");
    // ブレイクは撃破として「敵を倒した際」のPS2も発動させ（R-TEX-03 #2）、そのPP消費で
    // EXゲージが1増える。AP消費による増加は両者に共通のため、差はPS2の1と分岐の加算1になる。
    expect(broken.passives).toEqual([{ skillDefinitionId: "SKL_HIIRO_LONEWOLF_PS2", exGained: 1 }]);
    expect(survived.passives).toEqual([]);
    expect(broken.subject.currentExtraGauge - survived.subject.currentExtraGauge).toBe(2);
  });

  it("IT-R-TEX-03-007 [R-TEX-03]: ドロテアEXで敵をブレイクさせると、自身のAPを加算する", () => {
    const broken = useSkill({
      unitDefinitionId: "UNIT_DOROTHEA_GRACE",
      skillDefinitionId: "SKL_DOROTHEA_GRACE_EX",
      actionType: "EX",
      enemyHp: 1,
      subjectState: { currentAp: 2, currentExtraGauge: BOARD_LIMITS.maximumExtraGauge },
    });
    expect(broken.eventTypes).toContain("UnitBroken");
    expect(broken.applied).toContain("ACT_DOROTHEA_GRACE_EX_AP_UP");
    // EXはAPを消費しないため、2 + 1。
    expect(broken.subject.currentAp).toBe(3);
  });

  it("IT-R-TEX-03-008 [R-TEX-03]: 通常戦闘での撃破／非撃破の分岐は変わらない（純夏AS2）", () => {
    const defeated = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 1,
      exercise: false,
    });
    expect(defeated.eventTypes).toContain("UnitDefeated");
    expect(defeated.applied).toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");

    const survived = useSkill({
      unitDefinitionId: "UNIT_JUNKA_CHILDHOOD",
      skillDefinitionId: "SKL_JUNKA_CHILDHOOD_AS2",
      enemyHp: 5000,
      exercise: false,
    });
    expect(survived.applied).not.toContain("ACT_JUNKA_CHILDHOOD_AS2_AP_UP");
  });
});
