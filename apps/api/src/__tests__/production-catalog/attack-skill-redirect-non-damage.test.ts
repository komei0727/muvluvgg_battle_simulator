import { describe, expect, it } from "vitest";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  productionBoard,
  type BoardUnitSpec,
} from "../../testing/production-unit/skill-behaviour.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type { BattleDomainEvent } from "../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import { resolveSkillUse } from "../../domain/battle/resolution/action-skill-use-resolver.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";

/**
 * R-INT-02（攻撃スキルの攻撃しない分岐）: 攻撃スキルかどうかは実際に解決した効果ではなく
 * スキル定義で決まる。エヴィ（運営委員・演習）AS1は偵察中にダメージを持たない分岐へ進むが、
 * 攻撃スキルのため「攻撃される前」のかばう（イーヴィーPS1・ルナPS1）が発動し、その分岐の
 * バフ解除・与ダメージ減少・注目は引き寄せ先へ付く（肩代わりの軽減はダメージが無いため関係しない）。
 */

const CHUMOKU = "MARKER_EVIE_ORGANIZER_TEX_CHUMOKU";
const TEISATSU = "MARKER_EVIE_ORGANIZER_TEX_TEISATSU";

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  "UNIT_EVIE_ORGANIZER_TEX",
  "UNIT_EVIE_ECO",
  "UNIT_LUNA_HUNGRY",
]);

/** AS1は注目の少ない敵を優先するため、元の対象だけ注目0にして選ばせる。 */
const ORIGINAL: BoardUnitSpec = {
  id: "enemy:original",
  position: { column: "CENTER", row: "FRONT" },
};

const EVIE: BoardUnitSpec = {
  id: "enemy:evie",
  position: { column: "LEFT", row: "FRONT" },
  unitDefinitionId: "UNIT_EVIE_ECO",
  state: { currentHp: 10000 },
  markers: [{ markerId: CHUMOKU, stackCount: 1 }],
};

const LUNA: BoardUnitSpec = {
  id: "enemy:luna",
  position: { column: "RIGHT", row: "FRONT" },
  unitDefinitionId: "UNIT_LUNA_HUNGRY",
  state: { currentHp: 10000 },
  markers: [{ markerId: CHUMOKU, stackCount: 1 }],
};

/** エヴィ（運営委員・演習）のAS1を実`resolveSkillUse`経路で1回使わせる。 */
function useAs1(enemies: readonly BoardUnitSpec[], options: { readonly teisatsu: boolean }) {
  const board = productionBoard(snapshot, "UNIT_EVIE_ORGANIZER_TEX", {
    allies: [],
    enemies,
    ...(options.teisatsu ? { subject: { markers: [{ markerId: TEISATSU }] } } : {}),
  });
  const skill = board.definitions.skillDefinitions.get(
    createSkillDefinitionId("SKL_EVIE_ORGANIZER_TEX_AS1"),
  )!;
  const recorder = new EventRecorder(createBattleId("B_ATTACK_SKILL_REDIRECT"));
  const result = resolveSkillUse(
    board.subject,
    skill,
    "AS",
    "AS",
    board.units,
    board.definitions,
    new SequenceRandomSource(new Array<number>(64).fill(0.5)),
    recorder,
    1,
    0,
    createActionId("B_ATTACK_SKILL_REDIRECT:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events = recorder.getEvents();
  const activated = events
    .filter((event) => event.eventType === "PassiveActivated")
    .map((event) => String((event.payload as { skillDefinitionId: string }).skillDefinitionId));
  const redirects = events
    .filter(
      (event): event is Extract<BattleDomainEvent, { eventType: "DamageRedirected" }> =>
        event.eventType === "DamageRedirected",
    )
    .map((event) => ({
      action: String(event.payload.effectActionDefinitionId),
      reason: event.payload.reason,
      from: String(event.payload.originalTargetUnitId),
      to: String(event.payload.newTargetUnitId),
    }));
  const unit = (id: string): BattleUnit =>
    result.units.find((candidate) => candidate.battleUnitId === id)!;
  return { activated, redirects, unit };
}

function chumokuStacks(unit: BattleUnit): number {
  return unit.markers.grants
    .filter((marker) => marker.markerId === CHUMOKU)
    .reduce((sum, marker) => sum + marker.stackCount, 0);
}

function hasDmgDown(unit: BattleUnit): boolean {
  return unit.appliedEffects.some(
    (effect) => effect.effectActionDefinitionId === "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN",
  );
}

describe("attack skill redirect without damage (R-INT-02)", () => {
  it("IT-CAT-ATKREDIR-001 [R-INT-02, R-ATM-03]: 偵察中のAS1はかばうを誘発し、バフ解除・与ダメージ減少・注目はイーヴィーへ付く", () => {
    const { activated, redirects, unit } = useAs1([ORIGINAL, EVIE], { teisatsu: true });

    expect(activated).toContain("SKL_EVIE_ECO_PS1");
    // ダメージが無いため肩代わり（50%ガード）は成立せず、引き寄せだけが働く。
    expect(redirects).toEqual([
      {
        action: "ACT_EVIE_ORGANIZER_TEX_AS1_REMOVE_BUFFS",
        reason: "TARGET_REDIRECT",
        from: "enemy:original",
        to: "enemy:evie",
      },
      {
        action: "ACT_EVIE_ORGANIZER_TEX_AS1_DMG_DOWN",
        reason: "TARGET_REDIRECT",
        from: "enemy:original",
        to: "enemy:evie",
      },
      {
        action: "ACT_EVIE_ORGANIZER_TEX_CHUMOKU_MARKER",
        reason: "TARGET_REDIRECT",
        from: "enemy:original",
        to: "enemy:evie",
      },
    ]);

    expect(hasDmgDown(unit("enemy:original"))).toBe(false);
    expect(chumokuStacks(unit("enemy:original"))).toBe(0);
    expect(hasDmgDown(unit("enemy:evie"))).toBe(true);
    expect(chumokuStacks(unit("enemy:evie"))).toBe(2);
  });

  it("IT-CAT-ATKREDIR-002 [R-INT-02]: ルナの引き寄せも同じく偵察中のAS1の効果を引き寄せる", () => {
    const { activated, redirects, unit } = useAs1([ORIGINAL, LUNA], { teisatsu: true });

    expect(activated).toContain("SKL_LUNA_HUNGRY_PS1");
    expect(redirects.map(({ reason, from, to }) => ({ reason, from, to }))).toEqual(
      Array.from({ length: 3 }, () => ({
        reason: "TARGET_REDIRECT",
        from: "enemy:original",
        to: "enemy:luna",
      })),
    );
    expect(hasDmgDown(unit("enemy:original"))).toBe(false);
    expect(hasDmgDown(unit("enemy:luna"))).toBe(true);
    expect(chumokuStacks(unit("enemy:luna"))).toBe(2);
  });

  it("IT-CAT-ATKREDIR-003 [R-INT-02]: かばうが無ければ偵察中のAS1の効果は元の対象へ付く", () => {
    const { activated, redirects, unit } = useAs1(
      [ORIGINAL, { ...EVIE, state: { ...EVIE.state, currentPp: 0 } }],
      { teisatsu: true },
    );

    expect(activated).not.toContain("SKL_EVIE_ECO_PS1");
    expect(redirects).toEqual([]);
    expect(hasDmgDown(unit("enemy:original"))).toBe(true);
    expect(chumokuStacks(unit("enemy:original"))).toBe(1);
    expect(hasDmgDown(unit("enemy:evie"))).toBe(false);
  });

  it("IT-CAT-ATKREDIR-004 [R-INT-01]: 偵察でないAS1の攻撃は従来どおり引き寄せ・肩代わりされる", () => {
    const { redirects, unit } = useAs1([ORIGINAL, EVIE], { teisatsu: false });

    expect(redirects).toEqual([
      {
        action: "ACT_EVIE_ORGANIZER_TEX_AS1_DAMAGE",
        reason: "TARGET_REDIRECT",
        from: "enemy:original",
        to: "enemy:evie",
      },
      {
        action: "ACT_EVIE_ORGANIZER_TEX_AS1_DAMAGE",
        reason: "COVER",
        from: "enemy:evie",
        to: "enemy:evie",
      },
    ]);
    // 盤面の既定HPは5000。
    expect(unit("enemy:original").currentHp).toBe(5000);
    expect(unit("enemy:evie").currentHp).toBeLessThan(10000);
  });
});
