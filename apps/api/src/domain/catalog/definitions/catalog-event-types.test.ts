import { describe, expect, it } from "vitest";
import {
  capturesTargetMaximumHp,
  allowsSelfWithoutUnit,
  canCauseActivation,
  CANDIDATE_DIAGNOSTIC_TYPES,
  EVENT_DEFINITIONS,
  findEventDefinition,
  resolvePayloadField,
  eventTypesMatchedTo,
  substituteTriggerEventType,
  type EventDefinition,
} from "./catalog-event-types.js";

const DEFINITIONS: readonly (readonly [string, EventDefinition])[] =
  Object.entries(EVENT_DEFINITIONS);

describe("EVENT_DEFINITIONS (08_ドメインイベント.md)", () => {
  it("UT-CAT-EVT-001: カタログ専用だった旧4種は未定義、候補の診断記録は契機にできない", () => {
    for (const retired of [
      "ActionPointConsumed",
      "ChargeReleaseReady",
      "ExtraGaugeConsumed",
      "TargetBindingsResolved",
    ]) {
      expect(findEventDefinition(retired), retired).toBeUndefined();
    }
    for (const diagnostic of CANDIDATE_DIAGNOSTIC_TYPES) {
      expect(findEventDefinition(diagnostic), diagnostic).toBeUndefined();
    }
    // プロトタイプの名前を定義済みイベントと取り違えない。
    expect(findEventDefinition("toString")).toBeUndefined();
  });

  it("UT-CAT-EVT-002: 契機にできるイベントは、payload・発生元・対象数・参照時点をすべて定める", () => {
    for (const [name, definition] of DEFINITIONS) {
      expect(definition.source.length, name).toBeGreaterThan(0);
      expect(definition.targets.length, name).toBeGreaterThan(0);
      expect(definition.targetStates.length, name).toBeGreaterThan(0);
      if (definition.trigger.kind === "ALLOWED") {
        expect(definition.payload, name).toBeDefined();
      }
      // SELFの特例は、その役割のユニットが居ない経路にだけ意味を持つ。
      if (definition.selfWithoutSource !== undefined) {
        expect(definition.source, name).toContain("SYSTEM");
      }
      if (definition.selfWithoutTarget !== undefined) {
        expect(definition.targets, name).toContain("NONE");
      }
    }
  });

  it("UT-CAT-EVT-003: 読み替えは所有者の種類ごとに一方向で決まる", () => {
    expect(substituteTriggerEventType("UnitBroken", "UNIT")).toBe("UnitDefeated");
    expect(substituteTriggerEventType("UnitDefeated", "UNIT")).toBeUndefined();
    expect(substituteTriggerEventType("FormationDeployed", "MEMORY")).toBe("BattleStarted");
    expect(substituteTriggerEventType("FormationDeployed", "UNIT")).toBeUndefined();
    expect(substituteTriggerEventType("BattleStarted", "MEMORY")).toBeUndefined();
  });

  it("UT-CAT-EVT-008 [R-TEX-03, R-TWR-05]: 宣言した契機に照合され得る種別は、読み替え元を所有者ごとに含む", () => {
    expect(eventTypesMatchedTo("UnitDefeated", "UNIT")).toEqual(["UnitDefeated", "UnitBroken"]);
    expect(eventTypesMatchedTo("BattleStarted", "UNIT")).toEqual(["BattleStarted"]);
    expect(eventTypesMatchedTo("BattleStarted", "MEMORY")).toEqual([
      "BattleStarted",
      "FormationDeployed",
    ]);
    expect(eventTypesMatchedTo("TurnStarted", "UNIT")).toEqual(["TurnStarted"]);
    // 全種別について、読み替えの表と逆引きが食い違わない。
    for (const owner of ["UNIT", "MEMORY"] as const) {
      for (const [actual] of DEFINITIONS) {
        const declared = substituteTriggerEventType(actual, owner);
        if (declared !== undefined) {
          expect(eventTypesMatchedTo(declared, owner), actual).toContain(actual);
        }
      }
    }
  });

  it("UT-CAT-EVT-004: 発生元・対象の無いSELFは、表で許した所有者とイベントだけで成立する", () => {
    expect(allowsSelfWithoutUnit("TurnStarted", "SOURCE", "UNIT")).toBe(true);
    expect(allowsSelfWithoutUnit("TurnStarted", "TARGET", "MEMORY")).toBe(true);
    expect(allowsSelfWithoutUnit("PassiveResolved", "TARGET", "UNIT")).toBe(true);
    expect(allowsSelfWithoutUnit("PassiveResolved", "TARGET", "MEMORY")).toBe(false);
    expect(allowsSelfWithoutUnit("ActionCompleting", "TARGET", "UNIT")).toBe(false);
    expect(allowsSelfWithoutUnit("NoSuchEvent", "SOURCE", "UNIT")).toBe(false);
  });

  it("UT-CAT-EVT-006 [R-PS-01]: 発生時点の最大HPを保持するのは、HPの減少量か増減前後を対象とともに持つ被弾イベントである", () => {
    const damaging = DEFINITIONS.filter(
      ([, { payload }]) =>
        payload !== undefined && "hitPointDamage" in payload && "hpBefore" in payload,
    );
    expect(damaging.length).toBeGreaterThan(0);
    expect(
      DEFINITIONS.filter(([name]) => capturesTargetMaximumHp(name)).map(([name]) => name),
    ).toEqual(damaging.map(([name]) => name));
  });

  it("UT-CAT-EVT-005: 別名はUnitBeingAttackedのdamageTypeだけを集合へ読み替える", () => {
    expect(resolvePayloadField("UnitBeingAttacked", "damageType")).toMatchObject({
      name: "damageTypes",
      anyElement: true,
    });
    expect(resolvePayloadField("ReflectedDamageGenerated", "damageType")).toMatchObject({
      name: "damageType",
      anyElement: false,
    });
    expect(resolvePayloadField("ReflectedDamageGenerated", "damageTypes")).toBeUndefined();
  });

  it("UT-CAT-EVT-007 [R-PS-01, R-MEM-01]: 発動の原因になれるのは、契機にできる種別・経路と、所有者の種類ごとの読み替え先を持つイベントだけである", () => {
    const none = {};
    for (const [name, { trigger }] of DEFINITIONS) {
      if (trigger.kind !== "FORBIDDEN") {
        continue;
      }
      for (const owner of ["UNIT", "MEMORY"] as const) {
        expect(canCauseActivation({ eventType: name, payload: none }, owner), name).toBe(
          trigger.matchedAs?.owners.includes(owner) === true,
        );
      }
    }
    expect(canCauseActivation({ eventType: "UnitBroken", payload: none }, "UNIT")).toBe(true);
    expect(canCauseActivation({ eventType: "FormationDeployed", payload: none }, "UNIT")).toBe(
      false,
    );
    expect(canCauseActivation({ eventType: "FormationDeployed", payload: none }, "MEMORY")).toBe(
      true,
    );
    const resourceChanged = (reason: string) =>
      canCauseActivation({ eventType: "ResourceChanged", payload: { reason } }, "UNIT");
    expect(["EFFECT_ACTION", "EX_GAIN"].map(resourceChanged)).toEqual([true, true]);
    expect(["TURN_RECOVERY", "SKILL_COST", "WAIT_COST"].map(resourceChanged)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
