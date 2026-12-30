import { describe, expect, it } from "vitest";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";
import { buildRosterIndex } from "../details/event-presentation.js";
import { projectEffectTrace } from "./effect-trace-projector.js";
import { projectEffectFocus, projectEffectFocusOptions } from "./effect-focus-projector.js";
import { createSequenceLocator } from "./trace-sequence-locator.js";

const ROSTER = buildRosterIndex([
  { battleUnitId: "ally:1", unitDefinitionId: "UNIT_A", side: "ALLY", displayName: "味方A" },
  { battleUnitId: "ally:2", unitDefinitionId: "UNIT_B", side: "ALLY", displayName: "味方B" },
  { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_C", side: "ENEMY", displayName: "敵C" },
]);

function event(
  sequence: number,
  type: string,
  turnNumber: number,
  extra: Record<string, unknown> = {},
): BattleLogEventResponse {
  return { sequence, type, turnNumber, ...extra };
}

function applied(
  sequence: number,
  turnNumber: number,
  effectInstanceId: string,
  effectActionDefinitionId: string,
  origin: Record<string, unknown>,
  extraDetails: Record<string, unknown> = {},
): BattleLogEventResponse {
  return event(sequence, "EFFECT_APPLIED", turnNumber, {
    ...origin,
    details: {
      effectInstanceId,
      effectActionDefinitionId,
      targetUnitId: "enemy:1",
      ...extraDetails,
    },
  });
}

function consumed(
  sequence: number,
  skillUseId: string,
  before: number,
  effectInstanceId = "i1",
): BattleLogEventResponse {
  return event(sequence, "EFFECT_CONSUMPTION_CHANGED", 1, {
    skillUseId,
    sourceUnitId: "enemy:1",
    details: { effectInstanceId, kind: "INCOMING_HIT", before, after: before - 1 },
  });
}

// 区間: 0 ターン1開始 / 1 味方Aの行動 / 2 味方Bの行動 / 3 味方Bの行動 / 4 ターン2開始
const EVENTS: readonly BattleLogEventResponse[] = [
  event(1, "TURN_STARTED", 1),
  event(9, "SKILL_USE_STARTED", 1, { skillUseId: "su-1", sourceUnitId: "ally:1" }),
  applied(
    10,
    1,
    "i1",
    "EFF_DEBUFF",
    { skillUseId: "su-1", sourceUnitId: "ally:1" },
    { consumptionKind: "INCOMING_HIT", consumptionMaxCount: 2 },
  ),
  event(20, "SKILL_USE_STARTED", 1, { skillUseId: "su-2", sourceUnitId: "ally:2" }),
  consumed(21, "su-2", 2),
  event(31, "SKILL_USE_STARTED", 1, { skillUseId: "su-3", sourceUnitId: "ally:2" }),
  consumed(32, "su-3", 1),
  event(33, "EFFECT_EXPIRED", 1, { details: { effectInstanceId: "i1", reason: "CONSUMPTION" } }),
  applied(
    40,
    2,
    "i2",
    "EFF_DEBUFF",
    { sourceUnitId: "ally:1" },
    { consumptionKind: "INCOMING_HIT", consumptionMaxCount: 2 },
  ),
  applied(41, 2, "i3", "EFF_MEMORY", { sourceSide: "ALLY" }),
];

const SEGMENTS = [
  { kind: "SYSTEM" as const, turnNumber: 1 },
  { kind: "ACTION" as const, turnNumber: 1, actionOrderInTurn: 1 },
  { kind: "ACTION" as const, turnNumber: 1, actionOrderInTurn: 2 },
  { kind: "ACTION" as const, turnNumber: 1, actionOrderInTurn: 3 },
  { kind: "SYSTEM" as const, turnNumber: 2 },
];

function stepsOf(...groups: number[][]) {
  return groups.map((sequences) => ({
    events: EVENTS.filter((candidate) => sequences.includes(candidate.sequence as number)),
  }));
}

const LOCATE = createSequenceLocator([
  stepsOf([1]),
  stepsOf([9], [10]),
  stepsOf([20], [21]),
  stepsOf([31], [32], [33]),
  stepsOf([40, 41]),
]);

const TRACE = projectEffectTrace(EVENTS);

describe("projectEffectFocusOptions", () => {
  it("UI-UT-ATR-062: ログに現れた効果定義を付与元のキャラごとにまとめ、メモリー由来は「メモリー（陣営）」、付与元が複数なら「複数の付与元」へ入れる。まとまりは最初の付与の順に並ぶ", () => {
    const mixed = projectEffectTrace([
      ...EVENTS,
      applied(50, 2, "i4", "EFF_MEMORY", { sourceUnitId: "ally:2" }),
    ]);

    expect(projectEffectFocusOptions(TRACE, ROSTER)).toEqual([
      { label: "味方A", options: [{ id: "EFF_DEBUFF", label: "EFF_DEBUFF" }] },
      { label: "メモリー（味方）", options: [{ id: "EFF_MEMORY", label: "EFF_MEMORY" }] },
    ]);
    expect(projectEffectFocusOptions(mixed, ROSTER)).toEqual([
      { label: "味方A", options: [{ id: "EFF_DEBUFF", label: "EFF_DEBUFF" }] },
      { label: "複数の付与元", options: [{ id: "EFF_MEMORY", label: "EFF_MEMORY" }] },
    ]);
  });
});

describe("projectEffectFocus", () => {
  it("UI-UT-ATR-063: 注目した効果のインスタンスごとに付与・消費（回数/上限・消費者）・終了（終了の分類）の行が時点と移動先の位置を持ち、他の効果は含まない", () => {
    const view = projectEffectFocus({
      trace: TRACE,
      effectActionDefinitionId: "EFF_DEBUFF",
      locate: LOCATE,
      segments: SEGMENTS,
      roster: ROSTER,
    });

    expect(view.instances).toEqual([
      {
        key: "i1:10",
        effectInstanceId: "i1",
        label: "EFF_DEBUFF",
        logicalName: "EFF_DEBUFF",
        holder: "敵C",
        origin: "味方A",
        outcome: "CONSUMED",
        outcomeLabel: "消費された",
        rows: [
          {
            kind: "APPLIED",
            sequence: 10,
            when: "T1・行動1",
            position: { segmentIndex: 1, stepIndex: 1 },
            text: "付与",
          },
          {
            kind: "CONSUMED",
            sequence: 21,
            when: "T1・行動2",
            position: { segmentIndex: 2, stepIndex: 1 },
            text: "消費 1/2 · 消費者 味方B",
          },
          {
            kind: "CONSUMED",
            sequence: 32,
            when: "T1・行動3",
            position: { segmentIndex: 3, stepIndex: 1 },
            text: "消費 2/2 · 消費者 味方B",
          },
          {
            kind: "ENDED",
            sequence: 33,
            when: "T1・行動3",
            position: { segmentIndex: 3, stepIndex: 2 },
            text: "消費された",
            reason: "CONSUMPTION",
          },
        ],
      },
      {
        key: "i2:40",
        effectInstanceId: "i2",
        label: "EFF_DEBUFF",
        logicalName: "EFF_DEBUFF",
        holder: "敵C",
        origin: "味方A",
        outcome: "ONGOING",
        outcomeLabel: "継続中",
        rows: [
          {
            kind: "APPLIED",
            sequence: 40,
            when: "T2・システム",
            position: { segmentIndex: 4, stepIndex: 0 },
            text: "付与",
          },
        ],
      },
    ]);
  });

  it("UI-UT-ATR-064: タイムラインの印が区間ごとに付与・消費・終了の順で重複なく付く。上限の無い消費は回数を出さず、消費者を求められない消費は「-」を出す。注目が無い・ログに無い効果では空になる", () => {
    const view = projectEffectFocus({
      trace: TRACE,
      effectActionDefinitionId: "EFF_DEBUFF",
      locate: LOCATE,
      segments: SEGMENTS,
      roster: ROSTER,
    });
    expect(view.marksBySegment).toEqual(
      new Map([
        [1, ["APPLIED"]],
        [2, ["CONSUMED"]],
        [3, ["CONSUMED", "ENDED"]],
        [4, ["APPLIED"]],
      ]),
    );

    const noLimit = projectEffectFocus({
      trace: projectEffectTrace([
        applied(10, 1, "i1", "EFF_DEBUFF", { sourceUnitId: "ally:1" }),
        consumed(21, "su-unknown", 1),
      ]),
      effectActionDefinitionId: "EFF_DEBUFF",
      locate: LOCATE,
      segments: SEGMENTS,
      roster: ROSTER,
    });
    expect(noLimit.instances[0]?.rows[1]?.text).toBe("消費 · 消費者 -");

    const missing = projectEffectFocus({
      trace: TRACE,
      effectActionDefinitionId: "EFF_NOT_IN_LOG",
      locate: LOCATE,
      segments: SEGMENTS,
      roster: ROSTER,
    });
    expect(missing.instances).toEqual([]);
    expect(missing.marksBySegment.size).toBe(0);
  });

  it("UI-UT-ATR-080: 誘引の付け直し（R-TGT-14）で残り回数が戻ったことは消費に数えず、付け直しの行として時系列に並べる", () => {
    const attraction = { consumptionKind: "ATTRACTED_SKILL", consumptionMaxCount: 2 };
    const view = projectEffectFocus({
      trace: projectEffectTrace([
        applied(10, 1, "i1", "EFF_ATTRACTION", { sourceUnitId: "enemy:1" }, attraction),
        consumed(21, "su-2", 2),
        event(32, "EFFECT_CONSUMPTION_CHANGED", 1, {
          sourceUnitId: "enemy:1",
          details: { effectInstanceId: "i1", kind: "ATTRACTED_SKILL", before: 1, after: 2 },
        }),
        consumed(40, "su-3", 2),
      ]),
      effectActionDefinitionId: "EFF_ATTRACTION",
      locate: LOCATE,
      segments: SEGMENTS,
      roster: ROSTER,
    });
    expect(
      view.instances[0]?.rows.map(({ kind, text }) => [kind, text.split(" · 消費者")[0]]),
    ).toEqual([
      ["APPLIED", "付与"],
      ["CONSUMED", "消費 1/2"],
      ["APPLIED", "付け直し · 残り 1 → 2"],
      ["CONSUMED", "消費 1/2"],
    ]);
  });

  describe("毒の統合（R-DOT-04）", () => {
    // i1 は味方Aの毒Aで付与され、味方Bの毒Bの再付与で毒Bの効果量が採られる（定義・付与元が入れ替わる）。
    // その後の毒Aの再付与は既存側が勝ち、定義は毒Bのまま変わらない。
    const MERGE_EVENTS: readonly BattleLogEventResponse[] = [
      applied(10, 1, "i1", "EFF_POISON_A", { sourceUnitId: "ally:1" }),
      event(20, "EFFECT_MERGED", 1, {
        sourceUnitId: "ally:2",
        details: {
          effectInstanceId: "i1",
          effectActionDefinitionId: "EFF_POISON_B",
          reason: "POISON_REAPPLY",
          tickDamageBefore: 100,
          tickDamageAfter: 150,
          magnitudeAfter: 0.05,
        },
      }),
      event(25, "EFFECT_MERGED", 1, {
        sourceUnitId: "ally:1",
        details: {
          effectInstanceId: "i1",
          effectActionDefinitionId: "EFF_POISON_A",
          reason: "POISON_REAPPLY",
          tickDamageBefore: 150,
          tickDamageAfter: 150,
        },
      }),
      event(33, "EFFECT_EXPIRED", 1, { details: { effectInstanceId: "i1", reason: "TIME_LIMIT" } }),
    ];
    const MERGE_TRACE = projectEffectTrace(MERGE_EVENTS);

    it("UI-UT-ATR-066: 統合で採用された定義も選択肢に出て、その付与元のまとまりに入る。採用されなかった統合は選択肢を変えない", () => {
      expect(projectEffectFocusOptions(MERGE_TRACE, ROSTER)).toEqual([
        { label: "味方A", options: [{ id: "EFF_POISON_A", label: "EFF_POISON_A" }] },
        { label: "味方B", options: [{ id: "EFF_POISON_B", label: "EFF_POISON_B" }] },
      ]);
    });

    it("UI-UT-ATR-067: 統合で定義が入れ替わると、元の定義の一覧は「統合で入れ替え」で終わり、採用された定義の一覧は「統合で採用」から始まって失効で終わる。印もそれぞれの定義の期間だけに付く", () => {
      const focusOf = (effectActionDefinitionId: string) =>
        projectEffectFocus({
          trace: MERGE_TRACE,
          effectActionDefinitionId,
          locate: LOCATE,
          segments: SEGMENTS,
          roster: ROSTER,
        });

      const replaced = focusOf("EFF_POISON_A");
      expect(replaced.instances).toEqual([
        {
          key: "i1:10",
          effectInstanceId: "i1",
          label: "EFF_POISON_A",
          logicalName: "EFF_POISON_A",
          holder: "敵C",
          origin: "味方A",
          outcome: "MERGED_AWAY",
          outcomeLabel: "統合で入れ替え",
          rows: [
            {
              kind: "APPLIED",
              sequence: 10,
              when: "T1・行動1",
              position: { segmentIndex: 1, stepIndex: 1 },
              text: "付与",
            },
            {
              kind: "ENDED",
              sequence: 20,
              when: "T1・行動2",
              position: { segmentIndex: 2, stepIndex: 0 },
              text: "統合で入れ替え",
              reason: "POISON_REAPPLY",
            },
          ],
        },
      ]);
      expect(replaced.marksBySegment).toEqual(
        new Map([
          [1, ["APPLIED"]],
          [2, ["ENDED"]],
        ]),
      );

      const adopted = focusOf("EFF_POISON_B");
      expect(adopted.instances).toEqual([
        {
          key: "i1:20",
          effectInstanceId: "i1",
          label: "EFF_POISON_B",
          logicalName: "EFF_POISON_B",
          holder: "敵C",
          origin: "味方B",
          outcome: "ENDED",
          outcomeLabel: "失効・解除",
          rows: [
            {
              kind: "APPLIED",
              sequence: 20,
              when: "T1・行動2",
              position: { segmentIndex: 2, stepIndex: 0 },
              text: "統合で採用",
            },
            {
              kind: "ENDED",
              sequence: 33,
              when: "T1・行動3",
              position: { segmentIndex: 3, stepIndex: 2 },
              text: "失効・解除",
              reason: "TIME_LIMIT",
            },
          ],
        },
      ]);
      expect(adopted.marksBySegment).toEqual(
        new Map([
          [2, ["APPLIED"]],
          [3, ["ENDED"]],
        ]),
      );
    });

    it("UI-UT-ATR-068: 同じ定義の再付与で効果量が上がると、同じインスタンスの期間が2件になり、一覧の識別子（key）は期間ごとに異なる", () => {
      const view = projectEffectFocus({
        trace: projectEffectTrace([
          applied(10, 1, "i1", "EFF_POISON_A", { sourceUnitId: "ally:1" }),
          event(20, "EFFECT_MERGED", 1, {
            sourceUnitId: "ally:1",
            details: {
              effectInstanceId: "i1",
              effectActionDefinitionId: "EFF_POISON_A",
              tickDamageBefore: 100,
              tickDamageAfter: 150,
            },
          }),
        ]),
        effectActionDefinitionId: "EFF_POISON_A",
        locate: LOCATE,
        segments: SEGMENTS,
        roster: ROSTER,
      });

      expect(view.instances.map((instance) => instance.key)).toEqual(["i1:10", "i1:20"]);
      expect(view.instances.map((instance) => instance.rows.map((row) => row.text))).toEqual([
        ["付与", "統合で入れ替え"],
        ["統合で採用"],
      ]);
    });
  });
});
