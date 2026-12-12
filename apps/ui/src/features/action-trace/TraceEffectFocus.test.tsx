import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EffectFocusInstance, EffectFocusView } from "./effect-focus-projector.js";
import { TraceEffectFocus } from "./TraceEffectFocus.js";

function period(
  effectInstanceId: string,
  startSequence: number,
  label: string,
  text: string,
): EffectFocusInstance {
  return {
    key: `${effectInstanceId}:${startSequence.toString()}`,
    effectInstanceId,
    label,
    logicalName: label,
    holder: "敵C",
    origin: "味方A",
    outcome: "ONGOING",
    outcomeLabel: "継続中",
    rows: [
      {
        kind: "APPLIED",
        sequence: startSequence,
        when: `T1・行動${startSequence.toString()}`,
        position: { segmentIndex: startSequence, stepIndex: 0 },
        text,
      },
    ],
  };
}

function viewOf(...instances: EffectFocusInstance[]): EffectFocusView {
  return { instances, marksBySegment: new Map() };
}

function renderFocus(selectedId: string, view: EffectFocusView) {
  return (
    <TraceEffectFocus
      options={[
        {
          label: "味方A",
          options: [
            { id: "EFF_POISON", label: "EFF_POISON" },
            { id: "EFF_GUARD", label: "EFF_GUARD" },
          ],
        },
      ]}
      selectedId={selectedId}
      view={view}
      isCurrent={() => false}
      onSelect={() => undefined}
      onJump={() => undefined}
    />
  );
}

describe("TraceEffectFocus", () => {
  it("UI-CT-222: 同じインスタンスの付与期間が2件並ぶ毒を選んだ後に別の効果へ切り替えると、前の効果の行が残らず新しい効果の行だけが出る", () => {
    // R-DOT-04: 同じ毒定義の再付与で効果量が上がると、同じインスタンスの期間が2件になる
    const { rerender } = render(
      renderFocus(
        "EFF_POISON",
        viewOf(period("i1", 1, "EFF_POISON", "付与"), period("i1", 3, "EFF_POISON", "統合で採用")),
      ),
    );
    const focus = screen.getByRole("region", { name: "注目" });
    expect(within(focus).getAllByRole("button")).toHaveLength(2);

    rerender(renderFocus("EFF_GUARD", viewOf(period("i9", 5, "EFF_GUARD", "付与"))));

    expect(
      within(focus)
        .getAllByRole("button")
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["T1・行動5 付与"]);
  });
});
