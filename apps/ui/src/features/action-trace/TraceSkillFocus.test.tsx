import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NO_SKILL_FOCUS_FILTER, type SkillFocusRow } from "./skill-focus-projector.js";
import { TraceSkillFocus } from "./TraceSkillFocus.js";

function row(interruptDepth: number): SkillFocusRow {
  return {
    key: `su-${interruptDepth.toString()}`,
    skillUseId: `su-${interruptDepth.toString()}`,
    sequence: interruptDepth + 1,
    when: "T1・行動1",
    position: { segmentIndex: 1, stepIndex: interruptDepth },
    label: `味方A-PS${interruptDepth.toString()}`,
    logicalName: `SKL_PS${interruptDepth.toString()}`,
    kindLabel: "PS",
    outcome: "COMPLETED",
    outcomeLabel: "完了",
    interruptDepth,
  };
}

describe("TraceSkillFocus", () => {
  it("UI-CT-227: PSの割り込みが処理の一覧と同じ区分で字下げされ、3段目は2段目と区別され、4段目以降は3段目と同じになる", () => {
    render(
      <TraceSkillFocus
        options={{ units: [{ id: "ally:1", label: "味方 味方A" }], skills: [] }}
        filter={NO_SKILL_FOCUS_FILTER}
        view={{ rows: [0, 1, 2, 3, 4].map(row), marksBySegment: new Map() }}
        isCurrent={() => false}
        onFilterChange={() => undefined}
        onReset={() => undefined}
        onJump={() => undefined}
      />,
    );
    const indentOf = (depth: number) =>
      screen.getByText(`味方A-PS${depth.toString()}`).parentElement?.className ?? "";

    expect(indentOf(0)).not.toMatch(/depth/);
    expect(indentOf(1)).toMatch(/depth1/);
    expect(indentOf(2)).toMatch(/depth2/);
    expect(indentOf(3)).toMatch(/depth3/);
    expect(indentOf(4)).toMatch(/depth3/);
  });
});
