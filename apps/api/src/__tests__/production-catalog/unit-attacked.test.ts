import { describe, expect, it } from "vitest";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  productionBoard,
  type BoardUnitSpec,
} from "../../testing/production-unit/skill-behaviour.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type {
  BattleDomainEvent,
  BattleDomainEventType,
} from "../../domain/battle/events/domain-event.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import { resolveSkillUse } from "../../domain/battle/resolution/action-skill-use-resolver.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createActionId } from "../../domain/shared/event-ids.js";
import { createBattleId } from "../../domain/shared/ids.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";

/**
 * R-ATM-03／R-INT-02: 実ユニットの攻撃で、攻撃前の観測・攻撃後の事実・実際の被弾者を
 * 別々に決めることを確かめる。千鶴AS1は2体への複数体攻撃、ヒイロ（孤狼）EXは敵全体への攻撃。
 */
const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  "UNIT_CHIZURU_DOMESTIC",
  "UNIT_HIIRO_LONEWOLF",
  "UNIT_YURIA_WILDCARD",
  "UNIT_EVIE_ECO",
]);

function use(
  unitDefinitionId: string,
  skillDefinitionId: string,
  skillType: "AS" | "EX",
  enemies: readonly BoardUnitSpec[],
) {
  const board = productionBoard(snapshot, unitDefinitionId, { allies: [], enemies });
  const actor: BattleUnit = {
    ...board.subject,
    currentExtraGauge: board.subject.maximumExtraGauge,
  };
  const recorder = new EventRecorder(createBattleId("B_UNIT_ATTACKED"));
  resolveSkillUse(
    actor,
    board.definitions.skillDefinitions.get(createSkillDefinitionId(skillDefinitionId))!,
    skillType,
    skillType,
    board.units.map((unit) => (unit.battleUnitId === actor.battleUnitId ? actor : unit)),
    board.definitions,
    new SequenceRandomSource(new Array<number>(200).fill(0.5)),
    recorder,
    1,
    0,
    createActionId("B_UNIT_ATTACKED:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events = recorder.getEvents().filter((event) => event.sourceUnitId === actor.battleUnitId);
  const targetsOf = (type: BattleDomainEventType, from: readonly BattleDomainEvent[] = events) =>
    from.filter((event) => event.eventType === type).flatMap((event) => event.targetUnitIds);
  return { events, targetsOf };
}

const YURIA = (column: "CENTER" | "LEFT"): BoardUnitSpec => ({
  id: "enemy:yuria",
  position: { column, row: "FRONT" },
  unitDefinitionId: "UNIT_YURIA_WILDCARD",
  state: { currentHp: 9000 },
});
const other = (id: string, column: "CENTER" | "LEFT" | "RIGHT"): BoardUnitSpec => ({
  id,
  position: { column, row: "FRONT" },
  state: { currentHp: 9000 },
});

describe("実ユニットの攻撃後の事実 (UnitAttacked)", () => {
  it.each([
    { place: "先頭", yuria: "CENTER", rest: "LEFT", attacked: "enemy:yuria" },
    { place: "2体目", yuria: "LEFT", rest: "CENTER", attacked: "enemy:other" },
  ] as const)(
    "IT-CAT-UNITATK-001 [R-ATM-03]: 千鶴AS1の2体攻撃は、ユリアが$placeでも攻撃前は2体、攻撃後は先頭の1体だけへ記録する",
    ({ yuria, rest, attacked }) => {
      const { targetsOf } = use("UNIT_CHIZURU_DOMESTIC", "SKL_CHIZURU_DOMESTIC_AS1", "AS", [
        YURIA(yuria),
        other("enemy:other", rest),
      ]);

      expect(new Set(targetsOf("UnitBeingAttacked"))).toEqual(
        new Set(["enemy:yuria", "enemy:other"]),
      );
      expect(new Set(targetsOf("DamageApplied"))).toEqual(new Set(["enemy:yuria", "enemy:other"]));
      expect(targetsOf("UnitAttacked")).toEqual([attacked]);
    },
  );

  it("IT-CAT-UNITATK-002 [R-INT-02]: エヴィは千鶴AS1の2体攻撃のうち先頭の1体分だけを引き受け、攻撃後は元の先頭へ記録する", () => {
    const { events, targetsOf } = use("UNIT_CHIZURU_DOMESTIC", "SKL_CHIZURU_DOMESTIC_AS1", "AS", [
      other("enemy:first", "CENTER"),
      other("enemy:second", "LEFT"),
      {
        id: "enemy:evie",
        position: { column: "RIGHT", row: "BACK" },
        unitDefinitionId: "UNIT_EVIE_ECO",
        state: { currentHp: 9000 },
      },
    ]);

    expect(
      new Set(
        events.flatMap((event) =>
          event.eventType === "DamageRedirected" && event.payload.reason === "TARGET_REDIRECT"
            ? [event.payload.originalTargetUnitId]
            : [],
        ),
      ),
    ).toEqual(new Set(["enemy:first"]));
    expect(new Set(targetsOf("DamageApplied"))).toEqual(new Set(["enemy:evie", "enemy:second"]));
    expect(targetsOf("UnitAttacked")).toEqual(["enemy:first"]);
  });

  it("IT-CAT-UNITATK-003 [R-INT-02]: エヴィが範囲内にいる全体攻撃では、エヴィ自身を除く前列・絶対左の1体分を引き受ける", () => {
    const { events, targetsOf } = use("UNIT_HIIRO_LONEWOLF", "SKL_HIIRO_LONEWOLF_EX", "EX", [
      other("enemy:center", "CENTER"),
      other("enemy:right", "RIGHT"),
      other("enemy:left", "LEFT"),
      {
        id: "enemy:evie",
        position: { column: "CENTER", row: "BACK" },
        unitDefinitionId: "UNIT_EVIE_ECO",
        state: { currentHp: 9000 },
      },
    ]);

    // 最後の1件は、引き寄せた後にエヴィ自身が軽減して受けたことを表す肩代わりの記録。
    expect(
      new Set(
        events.flatMap((event) =>
          event.eventType === "DamageRedirected" ? [event.payload.originalTargetUnitId] : [],
        ),
      ),
    ).toEqual(new Set(["enemy:left", "enemy:evie"]));
    expect(new Set(targetsOf("DamageApplied"))).toEqual(
      new Set(["enemy:center", "enemy:right", "enemy:evie"]),
    );
    expect(targetsOf("UnitAttacked")).toHaveLength(1);
  });
});
