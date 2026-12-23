import { describe, expect, it } from "vitest";
import { recordedTrigger } from "../../../testing/fixtures/passive-trigger-events.js";
import { PendingOpportunityFrame, type ActivationOpportunity } from "./activation-opportunity.js";

function opportunity(eventType: string): ActivationOpportunity {
  return {
    event: recordedTrigger({ eventType, category: "FACT", payload: {} }),
    candidates: [],
    memoryCandidates: [],
  };
}

describe("PendingOpportunityFrame (決定B7)", () => {
  it("UT-R-ATM-01-010 [R-ATM-01]: 登録順に1回ずつ取り出し、排出中に登録された分は末尾に続く", () => {
    const frame = new PendingOpportunityFrame();
    const [first, second, late] = [opportunity("E1"), opportunity("E2"), opportunity("E3")];
    frame.register(first);
    frame.register(second);

    expect(frame.takeNext()).toBe(first);
    frame.register(late);
    expect(frame.takeNext()).toBe(second);
    expect(frame.takeNext()).toBe(late);
    expect(frame.takeNext()).toBeUndefined();
  });
});
