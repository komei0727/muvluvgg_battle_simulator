import { describe, expect, it } from "vitest";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { decrementActionCooldowns } from "../../domain/battle/model/cooldown-state.js";
import { resolveSkillUse } from "../../domain/battle/resolution/action-skill-use-resolver.js";
import type { DamageType } from "../../domain/catalog/definitions/catalog-enums.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  observeLifecycleDamageProbe,
  type DamageProbeObservation,
} from "../../testing/production-unit/damage-probe.js";
import {
  PRODUCTION_CATALOG_DIR,
  applyPrecedingActions,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";

/**
 * R-DMG-09: 原文が「攻撃を X% ガードする」自身へのガードは、被ダメージ補正（R-DMG-04、
 * 加算）とは別の倍率として積で効き、攻撃側の被ダメージ軽減無視（R-DMG-03）に貫かれない。
 * 実`catalog/`の定義で確かめる。
 *
 * 被攻撃側（`ally:subject`）へガードと被ダメージ+40%のデバフ（`ACT_URUU_TIMID_PS3_DMG_UP_DEBUFF`）
 * を前提アクションで付け、`enemy:front`から威力1.0の1ヒットを撃つ。盤面は攻撃力1000・
 * 防御力500のため基礎ダメージは500になる。
 */

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  "UNIT_SENKA_CHRISTMAS",
  "UNIT_DOROTHEA_GRACE",
  "UNIT_LUCIE_MAID",
  "UNIT_SHIRANA_SORA",
  "UNIT_OLGA_NADYA_BOND",
  "UNIT_OLGA_NADYA_BOND_TEX",
  "UNIT_NANAE_SOVEREIGN_TEX",
  "UNIT_URUU_TIMID",
  "UNIT_FEE_ORGANIZER",
]);

const HOLDER = "ally:subject";
const DAMAGE_UP_40 = "ACT_URUU_TIMID_PS3_DMG_UP_DEBUFF";

interface GuardCase {
  readonly unitDefinitionId: string;
  readonly effectActionDefinitionId: string;
  readonly guardMultiplier: number;
  readonly damageType: DamageType;
  /** ガードだけが効いたときの被ダメージ（500 × ガード倍率）。 */
  readonly guarded: number;
  /** 被ダメージ+40%と同時に効いたときの被ダメージ（500 × 1.4 × ガード倍率）。加算なら別の値になる。 */
  readonly guardedWithDamageUp: number;
}

const GUARDS: readonly GuardCase[] = [
  {
    unitDefinitionId: "UNIT_SENKA_CHRISTMAS",
    effectActionDefinitionId: "ACT_SENKA_CHRISTMAS_PS1_DMG_DOWN_SELF",
    guardMultiplier: 0.5,
    damageType: "PHYSICAL",
    guarded: 250,
    guardedWithDamageUp: 350,
  },
  {
    unitDefinitionId: "UNIT_DOROTHEA_GRACE",
    effectActionDefinitionId: "ACT_DOROTHEA_GRACE_PS1_GUARD",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_LUCIE_MAID",
    effectActionDefinitionId: "ACT_LUCIE_MAID_PS1_GUARD",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_SHIRANA_SORA",
    effectActionDefinitionId: "ACT_SHIRANA_SORA_PS2_GUARD",
    guardMultiplier: 0.25,
    damageType: "EN",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_PS2_GUARD_30",
    guardMultiplier: 0.7,
    damageType: "PHYSICAL",
    guarded: 350,
    guardedWithDamageUp: 490,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_PS2_GUARD_75",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND_TEX",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_TEX_PS2_GUARD_30",
    guardMultiplier: 0.7,
    damageType: "PHYSICAL",
    guarded: 350,
    guardedWithDamageUp: 490,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND_TEX",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_TEX_PS2_GUARD_75",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_NANAE_SOVEREIGN_TEX",
    effectActionDefinitionId: "ACT_NANAE_SOVEREIGN_TEX_PS1_GUARD",
    guardMultiplier: 0.5,
    damageType: "PHYSICAL",
    guarded: 250,
    guardedWithDamageUp: 350,
  },
];
// オルガ（湯けむり・TEX）PS1 のガード（`ACT_OLGA_ONSEN_TEX_PS1_SELF_GUARD`）は、契機の攻撃の
// スキル使用に結びつく（`countTriggerSkillUse`）ため、前提アクションで付けたガードはどの攻撃にも
// 効かない。実際の攻撃前観測から同じヒットへ効く経路と、被ダメージ補正との積は
// `units/UNIT_OLGA_ONSEN_TEX.test.ts`（IT-UNIT-OLGA-ONSEN-TEX-007／008）で確かめる。

function strike(
  unitDefinitionId: string,
  effectActionDefinitionIds: readonly string[],
  options: { readonly damageType: DamageType; readonly damageReductionIgnoreRate?: number },
): DamageProbeObservation {
  const production = productionBoard(snapshot, unitDefinitionId);
  const units = applyPrecedingActions(
    production,
    effectActionDefinitionIds.map((effectActionDefinitionId) => ({
      effectActionDefinitionId,
      target: "SELF" as const,
    })),
  );
  return observeLifecycleDamageProbe({
    definitions: production.definitions,
    units,
    attackerUnitId: "enemy:front",
    targetUnitId: HOLDER,
    power: 1,
    hitCount: 1,
    damageType: options.damageType,
    accuracy: "GUARANTEED",
    critical: "PREVENTED",
    ...(options.damageReductionIgnoreRate === undefined
      ? {}
      : { piercing: { damageReductionIgnoreRate: options.damageReductionIgnoreRate } }),
  });
}

function hpLossOf(observation: DamageProbeObservation): number {
  return 0 - (observation.hpDeltas[HOLDER] ?? 0);
}

describe("原文「X%ガード」の自身へのガードは独立倍率（R-DMG-09）", () => {
  it.each(GUARDS)(
    "IT-CAT-GUARD-001 [R-DMG-09, R-DMG-04] $effectActionDefinitionId: 被ダメージ+40%のデバフと同時に効くと積になる",
    ({
      unitDefinitionId,
      effectActionDefinitionId,
      guardMultiplier,
      damageType,
      guardedWithDamageUp,
    }) => {
      const observation = strike(unitDefinitionId, [effectActionDefinitionId, DAMAGE_UP_40], {
        damageType,
      });
      expect(observation.calculated.incomingDamageMultiplier).toBeCloseTo(1.4);
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guardedWithDamageUp);
    },
  );

  it.each(GUARDS)(
    "IT-CAT-GUARD-002 [R-DMG-09, R-DMG-03] $effectActionDefinitionId: 被ダメージ軽減無視100%の攻撃でもガードは減らない",
    ({ unitDefinitionId, effectActionDefinitionId, guardMultiplier, damageType, guarded }) => {
      const observation = strike(unitDefinitionId, [effectActionDefinitionId], {
        damageType,
        damageReductionIgnoreRate: 1,
      });
      expect(observation.calculated.incomingDamageMultiplier).toBe(1);
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guarded);
    },
  );

  it.each(GUARDS)(
    "IT-CAT-GUARD-003 [R-DMG-09, R-EFF-05] Q-CAT-EFF-16 $effectActionDefinitionId: 同じガードが2件残っても重複せず1件分だけ効く",
    ({ unitDefinitionId, effectActionDefinitionId, guardMultiplier, damageType, guarded }) => {
      const observation = strike(
        unitDefinitionId,
        [effectActionDefinitionId, effectActionDefinitionId],
        { damageType },
      );
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guarded);
    },
  );

  it.each(["UNIT_OLGA_NADYA_BOND", "UNIT_OLGA_NADYA_BOND_TEX"])(
    "IT-CAT-GUARD-004 [R-DMG-09, R-EFF-05] Q-CAT-EFF-16 %s: PS2の30%ガードと75%ガードが同時に残ると強い75%だけが効く",
    (unitDefinitionId) => {
      const prefix = unitDefinitionId.replace("UNIT_", "ACT_");
      const observation = strike(
        unitDefinitionId,
        [`${prefix}_PS2_GUARD_30`, `${prefix}_PS2_GUARD_75`],
        { damageType: "PHYSICAL" },
      );
      expect(observation.calculated.guardMultiplier).toBe(0.25);
      expect(hpLossOf(observation)).toBe(125);
    },
  );

  it("IT-CAT-GUARD-005 [R-DMG-04] 原文が「被ダメージを X% 減少」の定義（泉花（クリスマス）AS1の20%減少）はガードにならず、被ダメージ補正として加算される", () => {
    const observation = strike(
      "UNIT_SENKA_CHRISTMAS",
      ["ACT_SENKA_CHRISTMAS_AS1_DMG_DOWN", DAMAGE_UP_40],
      { damageType: "PHYSICAL" },
    );
    expect(observation.calculated.guardMultiplier).toBe(1);
    expect(observation.calculated.incomingDamageMultiplier).toBeCloseTo(1.2);
    expect(hpLossOf(observation)).toBe(600);
  });

  it("IT-CAT-GUARD-006 [R-DMG-09, R-ATM-03, R-EFF-05] Q-CAT-EFF-16: 攻撃されずに残ったドロテアPS1のガードは、次の攻撃前の再発動で2件目が付いても1件分（×0.25）しか効かない", () => {
    // フィー（運営委員）AS2は「勝負」中なら主対象だけを攻撃するが、else側の列攻撃の対象
    // （同じ列の敵）も束縛が解決しているため「攻撃される直前」の観測を受ける（R-ATM-03 #2）。
    // 同じ列のドロテアはPS1を発動してガードを得るが、攻撃は来ないため消費されずに残る。
    // 「勝負」は解除不可で戦闘終了まで続くため、列攻撃は「勝負」状態でない別のフィーが撃つ。
    const board = productionBoard(snapshot, "UNIT_FEE_ORGANIZER", {
      subject: { markers: [{ markerId: "MARKER_FEE_ORGANIZER_SHOUBU" }], state: { currentPp: 0 } },
      allies: [
        {
          id: "ally:fee-without-shoubu",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: "UNIT_FEE_ORGANIZER",
          state: { currentPp: 0 },
        },
      ],
      enemies: [
        { id: "enemy:front", position: { column: "CENTER", row: "FRONT" } },
        {
          id: "enemy:dorothea",
          position: { column: "LEFT", row: "FRONT" },
          unitDefinitionId: "UNIT_DOROTHEA_GRACE",
        },
      ],
    });
    const skill = board.definitions.skillDefinitions.get(
      createSkillDefinitionId("SKL_FEE_ORGANIZER_AS2"),
    )!;
    const recorder = new EventRecorder(createBattleId("B_GUARD_RESTACK"));
    const random = new SequenceRandomSource(new Array<number>(256).fill(0.5));
    const useAs2 = (units: readonly BattleUnit[], actorUnitId: string, actionNumber: number) => {
      const actor = units.find((unit) => unit.battleUnitId === actorUnitId)!;
      return resolveSkillUse(
        actor,
        skill,
        "AS",
        "AS",
        units,
        board.definitions,
        random,
        recorder,
        1,
        0,
        createActionId(`B_GUARD_RESTACK:action:${actionNumber}`),
        recorder.nextResolutionScopeId(),
      ).units;
    };
    const guardsOf = (units: readonly BattleUnit[]) =>
      units
        .find((unit) => unit.battleUnitId === "enemy:dorothea")!
        .appliedEffects.filter(
          (effect) => effect.effectActionDefinitionId === "ACT_DOROTHEA_GRACE_PS1_GUARD",
        );

    const afterShoubu = useAs2(board.units, HOLDER, 1);
    const dorotheaAfterShoubu = afterShoubu.find((unit) => unit.battleUnitId === "enemy:dorothea")!;
    expect(dorotheaAfterShoubu.currentHp).toBe(
      board.units.find((unit) => unit.battleUnitId === "enemy:dorothea")!.currentHp,
    );
    expect(guardsOf(afterShoubu).map((effect) => effect.duration.consumptionRemaining)).toEqual([
      1,
    ]);
    expect(
      afterShoubu
        .find((unit) => unit.battleUnitId === HOLDER)!
        .markers.grants.map((marker) => String(marker.markerId)),
    ).toContain("MARKER_FEE_ORGANIZER_SHOUBU");

    // ドロテア自身の行動でPS1のCT（1行動）が明けた後、「勝負」状態でない別のフィーの
    // 列攻撃（else側）がドロテアへ届く。攻撃前にPS1が再発動し、ガードが2件になる。
    const nextAction = createActionId("B_GUARD_RESTACK:action:dorothea");
    const beforeRowAttack = afterShoubu.map((unit) =>
      unit.battleUnitId === "enemy:dorothea"
        ? { ...unit, cooldowns: decrementActionCooldowns(unit.cooldowns, nextAction).cooldowns }
        : unit,
    );
    const sequenceBefore = recorder.getEvents().length;
    const afterRowAttack = useAs2(beforeRowAttack, "ally:fee-without-shoubu", 2);

    const reactivations = recorder
      .getEvents()
      .slice(sequenceBefore)
      .filter(
        (event) =>
          event.eventType === "PassiveActivated" &&
          String((event.payload as { skillDefinitionId: string }).skillDefinitionId) ===
            "SKL_DOROTHEA_GRACE_PS1",
      );
    expect(reactivations).toHaveLength(1);
    const guardMultipliers = recorder
      .getEvents()
      .slice(sequenceBefore)
      .filter(
        (event) =>
          event.eventType === "DamageCalculated" &&
          String((event.payload as { targetUnitId: string }).targetUnitId) === "enemy:dorothea",
      )
      .map((event) => (event.payload as { guardMultiplier: number }).guardMultiplier);
    expect(guardMultipliers.length).toBeGreaterThan(0);
    expect(new Set(guardMultipliers)).toEqual(new Set([0.25]));
    // 列攻撃が両方のガードを消費し、どちらも残らない。
    expect(guardsOf(afterRowAttack)).toEqual([]);
  });
});
