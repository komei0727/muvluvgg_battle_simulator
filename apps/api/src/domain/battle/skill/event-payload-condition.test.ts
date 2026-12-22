import { describe, expect, it } from "vitest";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import { evaluateEventPayloadCondition } from "./event-payload-condition.js";

type PayloadCondition = Extract<ConditionDefinition, { kind: "EVENT_PAYLOAD" }>;

function payload(field: string, op: PayloadCondition["op"], value: string | number | boolean) {
  return { kind: "EVENT_PAYLOAD", field, op, value } as PayloadCondition;
}

describe("evaluateEventPayloadCondition (R-SKL-06 EVENT_PAYLOAD)", () => {
  it("UT-R-SKL-06-093: DamageAppliedの反射・リンクの印は、省略時をfalseとして比べる", () => {
    const direct = { eventType: "DamageApplied", payload: {} };
    for (const field of ["isReflectedDamage", "isLinkedDamage"]) {
      expect(evaluateEventPayloadCondition(payload(field, "EQ", false), direct)).toBe("TRUE");
      expect(evaluateEventPayloadCondition(payload(field, "EQ", true), direct)).toBe("FALSE");
      expect(
        evaluateEventPayloadCondition(payload(field, "EQ", true), {
          ...direct,
          payload: { [field]: true },
        }),
      ).toBe("TRUE");
    }
  });

  it("UT-R-SKL-06-094: 意味の定まらない省略は、否定の比較でも成立させずUNKNOWNにする", () => {
    const event = { eventType: "EffectApplied", payload: {} };
    expect(evaluateEventPayloadCondition(payload("statusKind", "EQ", "STUN"), event)).toBe(
      "UNKNOWN",
    );
    expect(evaluateEventPayloadCondition(payload("statusKind", "NEQ", "STUN"), event)).toBe(
      "UNKNOWN",
    );
  });

  it("UT-R-SKL-06-095: damageTypeの別名はUnitBeingAttackedだけに効き、集合のどれかで成立する", () => {
    const condition = payload("damageType", "EQ", "EN");
    const damageTypes = ["PHYSICAL", "EN"];
    expect(
      evaluateEventPayloadCondition(condition, {
        eventType: "UnitBeingAttacked",
        payload: { damageTypes },
      }),
    ).toBe("TRUE");
    expect(
      evaluateEventPayloadCondition(condition, {
        eventType: "DamageWillBeApplied",
        payload: { damageTypes },
      }),
    ).toBe("UNKNOWN");
  });
});
