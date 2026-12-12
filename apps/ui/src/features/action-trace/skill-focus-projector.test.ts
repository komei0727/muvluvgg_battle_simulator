import { describe, expect, it } from "vitest";
import { createEffectLabeler } from "../../lib/effect-display-label.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";
import { buildRosterIndex } from "../details/event-presentation.js";
import { projectSkillTimeline } from "./skill-timeline-projector.js";
import {
  NO_SKILL_FOCUS_FILTER,
  projectSkillFocus,
  projectSkillFocusOptions,
  reconcileSkillFocusFilter,
  type SkillFocusFilter,
} from "./skill-focus-projector.js";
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

function skillEvent(
  sequence: number,
  type: string,
  turnNumber: number,
  skillUseId: string,
  actorUnitId: string,
  skillDefinitionId: string,
  details: Record<string, unknown> = {},
): BattleLogEventResponse {
  return event(sequence, type, turnNumber, {
    skillUseId,
    sourceUnitId: actorUnitId,
    details: { actorUnitId, skillDefinitionId, ...details },
  });
}

// 区間: 0 ターン1開始（敵CのPS） / 1 味方Aの行動（味方BのPSが割り込む） /
//       2 味方Bの行動（EXが中断、メモリー発動） / 3 ターン2の味方Aの行動（チャージ解放が解決中）
const SEGMENT_EVENTS: readonly (readonly BattleLogEventResponse[])[] = [
  [
    event(1, "TURN_STARTED", 1),
    skillEvent(2, "PASSIVE_ACTIVATED", 1, "su-sys", "enemy:1", "SKL_C_PS1"),
    skillEvent(3, "PASSIVE_RESOLVED", 1, "su-sys", "enemy:1", "SKL_C_PS1"),
  ],
  [
    skillEvent(10, "SKILL_USE_STARTING", 1, "su-1", "ally:1", "SKL_A_AS1", { skillType: "AS" }),
    skillEvent(11, "PASSIVE_ACTIVATED", 1, "su-ps", "ally:2", "SKL_B_PS1"),
    skillEvent(12, "PASSIVE_RESOLVED", 1, "su-ps", "ally:2", "SKL_B_PS1"),
    skillEvent(13, "SKILL_USE_COMPLETED", 1, "su-1", "ally:1", "SKL_A_AS1", { skillType: "AS" }),
  ],
  [
    skillEvent(20, "SKILL_USE_STARTING", 1, "su-2", "ally:2", "SKL_B_EX", { skillType: "EX" }),
    skillEvent(21, "SKILL_USE_INTERRUPTED", 1, "su-2", "ally:2", "SKL_B_EX"),
    event(22, "MEMORY_TRIGGERED", 1, {
      skillUseId: "su-mem",
      sourceSide: "ALLY",
      details: { memoryDefinitionId: "MEM_X" },
    }),
  ],
  [skillEvent(30, "CHARGE_RELEASED", 2, "su-ch", "ally:1", "SKL_A_AS2")],
];

const EVENTS = SEGMENT_EVENTS.flat();

// 1イベント1ステップ。割り込んだPSのステップだけ深さ1を持つ（`projectTraceSteps`の`interruptDepth`）
const STEPS = SEGMENT_EVENTS.map((events) =>
  events.map((stepEvent) => ({
    events: [stepEvent],
    ...(typeof stepEvent["skillUseId"] === "string" ? { skillUseId: stepEvent["skillUseId"] } : {}),
    interruptDepth: stepEvent["skillUseId"] === "su-ps" ? 1 : 0,
  })),
);

const SEGMENTS = [
  { kind: "SYSTEM" as const, turnNumber: 1 },
  { kind: "ACTION" as const, turnNumber: 1, actionOrderInTurn: 1 },
  { kind: "ACTION" as const, turnNumber: 1, actionOrderInTurn: 2 },
  { kind: "ACTION" as const, turnNumber: 2, actionOrderInTurn: 1 },
];

const LABELER = createEffectLabeler(
  {
    skills: [
      { skillDefinitionId: "SKL_A_AS1", slotLabel: "AS1" },
      { skillDefinitionId: "SKL_A_AS2", slotLabel: "AS2" },
      { skillDefinitionId: "SKL_B_PS1", slotLabel: "PS1" },
      { skillDefinitionId: "SKL_B_EX", slotLabel: "EX" },
      { skillDefinitionId: "SKL_C_PS1", slotLabel: "PS1" },
    ],
  },
  ROSTER,
  EVENTS,
);

function filterOf(
  actorUnitIds: readonly string[] = [],
  skillDefinitionIds: readonly string[] = [],
): SkillFocusFilter {
  return { actorUnitIds, skillDefinitionIds };
}

function focus(filter: SkillFocusFilter = NO_SKILL_FOCUS_FILTER) {
  return projectSkillFocus({
    timeline: projectSkillTimeline(EVENTS),
    filter,
    locate: createSequenceLocator(STEPS),
    segments: SEGMENTS,
    stepsBySegment: STEPS,
    roster: ROSTER,
    labeler: LABELER,
  });
}

describe("projectSkillFocus", () => {
  it("UI-UT-ATR-069: 全員・全部では、メモリーを除く全ての発動が開始順に1行ずつ、時点・表示名・論理名・種別・結果・発動開始の位置を持ち、割り込んだPSだけが字下げされる", () => {
    const view = focus();

    expect(
      view.rows.map((row) => [
        row.when,
        row.label,
        row.logicalName,
        row.kindLabel,
        row.outcomeLabel,
        row.interruptDepth,
      ]),
    ).toEqual([
      ["T1・システム", "敵C-PS1", "SKL_C_PS1", "PS", "完了", 0],
      ["T1・行動1", "味方A-AS1", "SKL_A_AS1", "AS", "完了", 0],
      ["T1・行動1", "味方B-PS1", "SKL_B_PS1", "PS", "完了", 1],
      ["T1・行動2", "味方B-EX", "SKL_B_EX", "EX", "中断", 0],
      ["T2・行動1", "味方A-AS2", "SKL_A_AS2", "チャージ", "解決中", 0],
    ]);
    expect(view.rows.map((row) => row.position)).toEqual([
      { segmentIndex: 0, stepIndex: 1 },
      { segmentIndex: 1, stepIndex: 0 },
      { segmentIndex: 1, stepIndex: 1 },
      { segmentIndex: 2, stepIndex: 0 },
      { segmentIndex: 3, stepIndex: 0 },
    ]);
    expect(new Set(view.rows.map((row) => row.key)).size).toBe(5);
  });

  it("UI-UT-ATR-070: タイムラインの印は絞り込んでいるときだけ付き、ユニットとスキルの条件はANDで効く", () => {
    expect(focus().marksBySegment.size).toBe(0);

    const byUnit = focus(filterOf(["ally:2"]));
    expect(byUnit.rows.map((row) => row.label)).toEqual(["味方B-PS1", "味方B-EX"]);
    expect([...byUnit.marksBySegment]).toEqual([
      [1, ["ACTIVATED"]],
      [2, ["ACTIVATED"]],
    ]);

    const bySkill = focus(filterOf([], ["SKL_A_AS2"]));
    expect(bySkill.rows.map((row) => row.label)).toEqual(["味方A-AS2"]);
    expect([...bySkill.marksBySegment]).toEqual([[3, ["ACTIVATED"]]]);

    const both = focus(filterOf(["ally:2"], ["SKL_A_AS2"]));
    expect(both.rows).toEqual([]);
    expect(both.marksBySegment.size).toBe(0);
  });

  it("UI-UT-ATR-073: 同じ側で複数選ぶとどれかに一致する発動が並び、ユニットとスキルの間はANDで効く", () => {
    const units = focus(filterOf(["ally:2", "enemy:1"]));
    expect(units.rows.map((row) => row.label)).toEqual(["敵C-PS1", "味方B-PS1", "味方B-EX"]);
    expect([...units.marksBySegment.keys()]).toEqual([0, 1, 2]);

    const skills = focus(filterOf([], ["SKL_A_AS1", "SKL_C_PS1"]));
    expect(skills.rows.map((row) => row.label)).toEqual(["敵C-PS1", "味方A-AS1"]);

    const both = focus(filterOf(["ally:1", "ally:2"], ["SKL_A_AS2", "SKL_B_PS1", "SKL_C_PS1"]));
    expect(both.rows.map((row) => row.label)).toEqual(["味方B-PS1", "味方A-AS2"]);
    expect([...both.marksBySegment.keys()]).toEqual([1, 3]);
  });

  it("UI-UT-ATR-071: 解決器が無ければスキル種別番号の位置に論理名を出し、種別が読めない発動は種別を持たない", () => {
    const events = [
      event(1, "TARGETS_SELECTED", 1, {
        skillUseId: "su-x",
        sourceUnitId: "ally:1",
        details: { skillDefinitionId: "SKL_X" },
      }),
    ];
    const steps = [[{ events, skillUseId: "su-x", interruptDepth: 0 }]];
    const view = projectSkillFocus({
      timeline: projectSkillTimeline(events),
      filter: NO_SKILL_FOCUS_FILTER,
      locate: createSequenceLocator(steps),
      segments: [{ kind: "ACTION", turnNumber: 1, actionOrderInTurn: 1 }],
      stepsBySegment: steps,
      roster: ROSTER,
    });

    expect(view.rows[0]).toMatchObject({ label: "味方A-SKL_X", logicalName: "SKL_X" });
    expect(view.rows[0]?.kindLabel).toBeUndefined();
  });
});

describe("projectSkillFocusOptions", () => {
  it("UI-UT-ATR-072: ユニットはRosterの順に陣営つきで並び、発動の無いユニットは出ない。スキルは発動者のユニットの順・表示名の順に並び論理名を持ち、ユニットを絞るとそのユニットが発動したスキルだけになる", () => {
    const timeline = projectSkillTimeline(EVENTS);

    const all = projectSkillFocusOptions({ timeline, roster: ROSTER, labeler: LABELER });
    expect(all.units).toEqual([
      { id: "ally:1", label: "味方 味方A" },
      { id: "ally:2", label: "味方 味方B" },
      { id: "enemy:1", label: "敵 敵C" },
    ]);
    expect(all.skills.map((skill) => [skill.label, skill.logicalName])).toEqual([
      ["味方A-AS1", "SKL_A_AS1"],
      ["味方A-AS2", "SKL_A_AS2"],
      ["味方B-EX", "SKL_B_EX"],
      ["味方B-PS1", "SKL_B_PS1"],
      ["敵C-PS1", "SKL_C_PS1"],
    ]);

    const narrowed = projectSkillFocusOptions({
      timeline,
      roster: ROSTER,
      labeler: LABELER,
      actorUnitIds: ["ally:2"],
    });
    expect(narrowed.units).toEqual(all.units);
    expect(narrowed.skills.map((skill) => skill.id)).toEqual(["SKL_B_EX", "SKL_B_PS1"]);
  });

  it("UI-UT-ATR-074: ユニットを複数選ぶと、そのどれかが発動したスキルを発動者のユニットの順に出す。選ばなければ全スキルを出す", () => {
    const timeline = projectSkillTimeline(EVENTS);

    const narrowed = projectSkillFocusOptions({
      timeline,
      roster: ROSTER,
      labeler: LABELER,
      actorUnitIds: ["enemy:1", "ally:2"],
    });
    expect(narrowed.skills.map((skill) => skill.id)).toEqual([
      "SKL_B_EX",
      "SKL_B_PS1",
      "SKL_C_PS1",
    ]);

    const none = projectSkillFocusOptions({
      timeline,
      roster: ROSTER,
      labeler: LABELER,
      actorUnitIds: [],
    });
    expect(none.skills).toHaveLength(5);
  });
});

describe("reconcileSkillFocusFilter", () => {
  it("UI-UT-ATR-075: 選んだユニットの誰も発動していないスキルだけを選択から外し、他の選択は残す。ユニットを選んでいなければスキルを外さない", () => {
    const timeline = projectSkillTimeline(EVENTS);

    expect(
      reconcileSkillFocusFilter(timeline, filterOf(["ally:2"], ["SKL_A_AS1", "SKL_B_EX"])),
    ).toEqual(filterOf(["ally:2"], ["SKL_B_EX"]));
    expect(
      reconcileSkillFocusFilter(
        timeline,
        filterOf(["ally:1", "enemy:1"], ["SKL_A_AS1", "SKL_B_EX", "SKL_C_PS1"]),
      ),
    ).toEqual(filterOf(["ally:1", "enemy:1"], ["SKL_A_AS1", "SKL_C_PS1"]));
    expect(reconcileSkillFocusFilter(timeline, filterOf([], ["SKL_A_AS1", "SKL_B_EX"]))).toEqual(
      filterOf([], ["SKL_A_AS1", "SKL_B_EX"]),
    );
  });
});
