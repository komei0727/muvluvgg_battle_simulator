import { describe, expect, it } from "vitest";
import { formatEvent, buildRosterIndex } from "./event-formatters.js";
import effectLogFixture from "../../test/fixtures/effect-log-success.json";
import type { RosterEntry } from "../../entities/roster.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";

/**
 * 戦闘イベント移行で公開ログへ項目を足す前後の表示（決定一覧 B173・B174）。
 *
 * - 旧形式: 追加項目のない従来の応答・保存済みログ。従来の要約を維持し、追加項目に依存する
 *   表示だけを省く。欠落を0・空配列・固定継続ダメージとして補わない。
 * - 新形式: 追加項目が揃った応答。従来の要約に加え、追加項目を使った表示をする。
 * - 不正な形式: 追加項目の一部だけの欠落、該当しない効果への混入、型違い。当該イベントだけを
 *   汎用表示にし、他のイベントの表示は変えない。
 */

const roster: readonly RosterEntry[] = [
  { battleUnitId: "ally:1", unitDefinitionId: "UNIT_A", side: "ALLY", displayName: "エー" },
  { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_B", side: "ENEMY", displayName: "ビー" },
];
const rosterIndex = buildRosterIndex(roster);

function event(type: string, details: Record<string, unknown>): BattleLogEventResponse {
  return {
    sequence: 5,
    type,
    category: "FACT",
    turnNumber: 1,
    cycleNumber: 1,
    rootSequence: 1,
    sourceUnitId: "ally:1",
    targetUnitIds: ["enemy:1"],
    details,
    stateVersionBefore: 0,
    stateVersionAfter: 0,
  };
}

/** 汎用表示（`source → targets`）になったか。 */
function isGeneric(presentation: { readonly summary: string }): boolean {
  return presentation.summary === "エー → ビー";
}

describe("EFFECT_APPLICATION_REJECTED across log formats (B173, B174)", () => {
  const legacy = {
    battleUnitId: "enemy:1",
    effectActionDefinitionId: "ACT_POISON",
    blockingEffectInstanceId: "B:effect:1",
    reason: "IMMUNITY",
  };
  const legacySummary = formatEvent(
    event("EFFECT_APPLICATION_REJECTED", legacy),
    rosterIndex,
  ).summary;

  it("keeps the existing summary for a legacy rejection without the classification", () => {
    expect(legacySummary).toContain("付与が拒否されました（理由: IMMUNITY");
    expect(legacySummary).not.toContain("継続ダメージ");
  });

  it("keeps the same summary for the new format and adds the continuous damage kind", () => {
    const current = formatEvent(
      event("EFFECT_APPLICATION_REJECTED", {
        ...legacy,
        effectKind: "APPLY_CONTINUOUS_DAMAGE",
        categories: ["STATUS", "DEBUFF"],
        continuousDamageKind: "POISON",
      }),
      rosterIndex,
    ).summary;
    expect(current).toContain("付与が拒否されました（理由: IMMUNITY");
    expect(current).toContain("継続ダメージ: POISON");

    const notContinuous = formatEvent(
      event("EFFECT_APPLICATION_REJECTED", {
        ...legacy,
        effectKind: "APPLY_STAT_MOD",
        categories: [],
      }),
      rosterIndex,
    ).summary;
    expect(notContinuous).toBe(legacySummary);
  });

  it.each([
    ["only part of the classification", { effectKind: "APPLY_STAT_MOD" }],
    ["categories that is not a string array", { effectKind: "APPLY_STAT_MOD", categories: [1] }],
    [
      "a continuous damage rejection without its kind",
      { effectKind: "APPLY_CONTINUOUS_DAMAGE", categories: ["DEBUFF"] },
    ],
    [
      "a continuous damage kind on another effect",
      { effectKind: "APPLY_STAT_MOD", categories: [], continuousDamageKind: "BURN" },
    ],
    ["a continuous damage kind without the classification", { continuousDamageKind: "BURN" }],
  ])("falls back to the generic display for %s", (_label, added) => {
    expect(
      isGeneric(
        formatEvent(event("EFFECT_APPLICATION_REJECTED", { ...legacy, ...added }), rosterIndex),
      ),
    ).toBe(true);
  });
});

describe("EFFECT_APPLIED across log formats (B173, B174)", () => {
  const legacy = {
    effectInstanceId: "B:effect:2",
    effectActionDefinitionId: "ACT_BURN",
    targetUnitId: "enemy:1",
    duplicate: false,
    kindKey: "ACT_BURN",
    effectKind: "APPLY_CONTINUOUS_DAMAGE",
    categories: ["STATUS", "DEBUFF"],
    magnitude: 100,
    linkedEffectGroupId: null,
  };

  it("keeps the existing summary for a legacy continuous damage grant without its kind", () => {
    const summary = formatEvent(event("EFFECT_APPLIED", legacy), rosterIndex).summary;
    expect(summary).toContain("を付与しました");
    expect(summary).not.toContain("継続ダメージ");
  });

  it("adds the continuous damage kind for the new format", () => {
    const summary = formatEvent(
      event("EFFECT_APPLIED", { ...legacy, continuousDamageKind: "BURN" }),
      rosterIndex,
    ).summary;
    expect(summary).toContain("を付与しました");
    expect(summary).toContain("継続ダメージ: BURN");
  });

  it("shows an unknown continuous damage kind as received instead of rejecting the log", () => {
    const summary = formatEvent(
      event("EFFECT_APPLIED", { ...legacy, continuousDamageKind: "FROST" }),
      rosterIndex,
    ).summary;
    expect(summary).toContain("継続ダメージ: FROST");
  });

  it.each([
    [
      "a continuous damage kind on another effect",
      { effectKind: "APPLY_STAT_MOD", categories: [], continuousDamageKind: "FIXED" },
    ],
    ["a continuous damage kind that is not a string", { continuousDamageKind: 1 }],
  ])("falls back to the generic display for %s", (_label, changed) => {
    expect(
      isGeneric(formatEvent(event("EFFECT_APPLIED", { ...legacy, ...changed }), rosterIndex)),
    ).toBe(true);
  });
});

describe("EFFECT_ACTION_COMPLETED of REMOVE_MARKER across log formats (B173, B174)", () => {
  const legacy = {
    effectActionDefinitionId: "ACT_REMOVE_MARK",
    effectActionKind: "REMOVE_MARKER",
    targetUnitIds: ["enemy:1"],
    resultKind: "APPLIED",
  };
  const removal = {
    markerId: "MARKER_MARK",
    totalStackBefore: 6,
    totalStackAfter: 2,
    stackDelta: -4,
    removedStackCount: 4,
  };

  it("keeps the existing generic display for a legacy completion without the totals", () => {
    expect(isGeneric(formatEvent(event("EFFECT_ACTION_COMPLETED", legacy), rosterIndex))).toBe(
      true,
    );
  });

  it("shows the removed stack count for the new format", () => {
    const presentation = formatEvent(
      event("EFFECT_ACTION_COMPLETED", { ...legacy, ...removal }),
      rosterIndex,
    );
    expect(presentation.summary).toBe(
      "ビーのマーカー「MARKER_MARK」を4個解除しました（合計 6 → 2）。",
    );
    expect(presentation.logicalNames).toEqual(["ACT_REMOVE_MARK"]);
  });

  it("shows a skipped removal of zero as zero, not as missing", () => {
    const summary = formatEvent(
      event("EFFECT_ACTION_COMPLETED", {
        ...legacy,
        resultKind: "SKIPPED",
        markerId: "MARKER_MARK",
        totalStackBefore: 0,
        totalStackAfter: 0,
        stackDelta: 0,
        removedStackCount: 0,
      }),
      rosterIndex,
    ).summary;
    expect(summary).toBe("ビーのマーカー「MARKER_MARK」を0個解除しました（合計 0 → 0）。");
  });

  it("counts a removal offset by another re-grant by the removed count, not the delta", () => {
    const summary = formatEvent(
      event("EFFECT_ACTION_COMPLETED", {
        ...legacy,
        markerId: "MARKER_MARK",
        totalStackBefore: 2,
        totalStackAfter: 2,
        stackDelta: 0,
        removedStackCount: 1,
      }),
      rosterIndex,
    ).summary;
    expect(summary).toBe("ビーのマーカー「MARKER_MARK」を1個解除しました（合計 2 → 2）。");
  });

  it.each([
    ["one of the totals missing", { ...removal, removedStackCount: undefined }],
    ["a total that is not a non-negative integer", { ...removal, totalStackAfter: -1 }],
    ["a delta that differs from after minus before", { ...removal, stackDelta: -3 }],
    ["a skipped removal whose totals changed", { ...removal, resultKind: "SKIPPED" }],
    [
      "a skipped removal that removed stacks",
      {
        resultKind: "SKIPPED",
        markerId: "MARKER_MARK",
        totalStackBefore: 2,
        totalStackAfter: 2,
        stackDelta: 0,
        removedStackCount: 1,
      },
    ],
    ["a missing target", { ...removal, targetUnitIds: undefined }],
    ["an empty target list", { ...removal, targetUnitIds: [] }],
    ["more than one target", { ...removal, targetUnitIds: ["enemy:1", "enemy:2"] }],
    ["a target that is not a unit id", { ...removal, targetUnitIds: [1] }],
    ["a missing result kind", { ...removal, resultKind: undefined }],
    ["a missing effect action id", { ...removal, effectActionDefinitionId: undefined }],
  ])("falls back to the generic display for %s", (_label, changed) => {
    const details = Object.fromEntries(
      Object.entries({ ...legacy, ...changed }).filter(([, value]) => value !== undefined),
    );
    expect(isGeneric(formatEvent(event("EFFECT_ACTION_COMPLETED", details), rosterIndex))).toBe(
      true,
    );
  });

  it("falls back to the generic display when another effect carries the removal totals", () => {
    expect(
      isGeneric(
        formatEvent(
          event("EFFECT_ACTION_COMPLETED", {
            ...legacy,
            effectActionKind: "APPLY_MARKER",
            ...removal,
          }),
          rosterIndex,
        ),
      ),
    ).toBe(true);
  });
});

describe("RESOURCE_CHANGED across log formats (B173, B174)", () => {
  const byEffect = {
    battleUnitId: "enemy:1",
    resource: "HP",
    before: 1000,
    after: 1800,
    delta: 800,
    baseDelta: 800,
    reason: "EFFECT_ACTION",
    causeEventId: "B:1",
  };
  const summaryOf = (details: Record<string, unknown>) =>
    formatEvent(event("RESOURCE_CHANGED", details), rosterIndex);

  it("keeps the existing summary for a legacy change without its cause kind", () => {
    expect(summaryOf(byEffect).summary).toBe(
      "ビーのHPが1000 → 1800になりました（理由: EFFECT_ACTION）。",
    );
  });

  it("adds what the effect did for the new format, showing an unknown kind as received", () => {
    for (const effectChangeKind of ["HP_RATIO_PRESERVATION", "KIND_OF_THE_FUTURE"]) {
      expect(summaryOf({ ...byEffect, effectChangeKind }).summary).toBe(
        `ビーのHPが1000 → 1800になりました（理由: EFFECT_ACTION、${effectChangeKind}）。`,
      );
    }
  });

  it.each([
    [
      "the kind on a change no effect caused",
      { reason: "SKILL_COST", effectChangeKind: "CAPACITY_CLAMP" },
    ],
    ["a kind that is not a string", { effectChangeKind: 1 }],
    ["an empty kind", { effectChangeKind: "" }],
  ])("falls back to the generic display for %s", (_name, overrides) => {
    expect(isGeneric(summaryOf({ ...byEffect, ...overrides }))).toBe(true);
  });
});

describe("the real server response and a log mixing formats (A3-3①補足, B171-B174)", () => {
  const events = effectLogFixture.events as unknown as readonly BattleLogEventResponse[];
  const detailsOf = (target: BattleLogEventResponse) => target.details as Record<string, unknown>;
  const summaries = (log: readonly BattleLogEventResponse[]) =>
    log.map((entry) => formatEvent(entry, rosterIndex).summary);
  const indexOf = (type: string, matches: (details: Record<string, unknown>) => boolean) => {
    const index = events.findIndex((entry) => entry.type === type && matches(detailsOf(entry)));
    expect(index).toBeGreaterThanOrEqual(0);
    return index;
  };
  const isBurn = (details: Record<string, unknown>) => details["continuousDamageKind"] === "BURN";
  const removes = (count: number) => (details: Record<string, unknown>) =>
    details["effectActionKind"] === "REMOVE_MARKER" && details["removedStackCount"] === count;

  const preservesHpRatio = (details: Record<string, unknown>) =>
    details["effectChangeKind"] === "HP_RATIO_PRESERVATION";

  it("summarizes the grants, rejections, removals and resource changes the server publishes", () => {
    const shown = summaries(events);
    const applied = shown[indexOf("EFFECT_APPLIED", isBurn)];
    expect(applied).toContain("を付与しました");
    expect(applied).toContain("継続ダメージ: BURN");
    const rejected = shown[indexOf("EFFECT_APPLICATION_REJECTED", isBurn)];
    expect(rejected).toContain("付与が拒否されました");
    expect(rejected).toContain("継続ダメージ: BURN");
    expect(shown[indexOf("EFFECT_ACTION_COMPLETED", removes(1))]).toContain(
      "を1個解除しました（合計 1 → 0）",
    );
    expect(shown[indexOf("EFFECT_ACTION_COMPLETED", removes(0))]).toContain(
      "を0個解除しました（合計 0 → 0）",
    );
    expect(shown[indexOf("RESOURCE_CHANGED", preservesHpRatio)]).toContain(
      "（理由: EFFECT_ACTION、HP_RATIO_PRESERVATION）",
    );
  });

  it.each([
    ["EFFECT_APPLIED", isBurn, { effectKind: "APPLY_STAT_MOD" }],
    ["EFFECT_APPLICATION_REJECTED", isBurn, { categories: undefined }],
    ["EFFECT_ACTION_COMPLETED", removes(1), { stackDelta: undefined }],
    ["RESOURCE_CHANGED", preservesHpRatio, { reason: "SKILL_COST" }],
  ] as const)("a malformed %s changes only its own row of the log", (type, matches, broken) => {
    const before = summaries(events);
    const target = indexOf(type, matches);
    const after = summaries(
      events.map((entry, index) =>
        index === target
          ? {
              ...entry,
              details: { ...detailsOf(entry), ...broken },
            }
          : entry,
      ),
    );
    expect(after.flatMap((summary, index) => (summary === before[index] ? [] : [index]))).toEqual([
      target,
    ]);
    expect(after[target]).toMatch(/^\S+ → \S+$/);
  });
});
