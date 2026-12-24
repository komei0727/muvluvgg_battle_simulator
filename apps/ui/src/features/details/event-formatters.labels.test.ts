import { describe, expect, it } from "vitest";
import { buildRosterIndex, formatEvent } from "./event-formatters.js";
import { createEffectLabeler } from "../../lib/effect-display-label.js";
import type { EffectLabelCatalog } from "../../lib/effect-display-label.js";
import type { RosterEntry } from "../../entities/roster.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";

// docs/ui-design/01_UI要求・画面設計.md §8.10「スキル・効果の表示名」: イベントの要約の文言は
// スキル・効果を表示名で表し、論理名は`logicalNames`（行のツールチップ）へ回す。

const roster = buildRosterIndex([
  {
    battleUnitId: "ally:1",
    unitDefinitionId: "UNIT_A",
    side: "ALLY",
    displayName: "【約束】エー",
  },
  { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_B", side: "ENEMY", displayName: "ビー" },
] satisfies readonly RosterEntry[]);

const catalog: EffectLabelCatalog = {
  skills: [
    { skillDefinitionId: "SKL_A_AS1", slotLabel: "AS1" },
    { skillDefinitionId: "SKL_A_PS1", slotLabel: "PS1" },
  ],
  effects: [
    {
      effectActionDefinitionId: "ACT_ATK_UP",
      kind: "APPLY_STAT_MOD",
      stat: "ATTACK",
      valueType: "RATIO",
      constantMagnitude: 0.1,
    },
    { effectActionDefinitionId: "ACT_STUN", kind: "APPLY_STATUS", status: "STUN" },
    { effectActionDefinitionId: "ACT_COVER", kind: "APPLY_COVER" },
    { effectActionDefinitionId: "ACT_SURVIVE", kind: "APPLY_DEATH_SURVIVAL" },
    { effectActionDefinitionId: "ACT_POISON", kind: "APPLY_CONTINUOUS_DAMAGE" },
  ],
};

function event(
  overrides: Partial<BattleLogEventResponse> & { type: string; sequence: number },
): BattleLogEventResponse {
  return {
    category: "FACT",
    turnNumber: 1,
    cycleNumber: 1,
    rootSequence: overrides.sequence,
    targetUnitIds: [],
    details: {},
    stateVersionBefore: 0,
    stateVersionAfter: 0,
    ...overrides,
  };
}

const skillStarted = event({
  sequence: 1,
  type: "SKILL_USE_STARTED",
  skillUseId: "su-1",
  sourceUnitId: "ally:1",
  details: { actorUnitId: "ally:1", skillDefinitionId: "SKL_A_AS1" },
});

const applied = event({
  sequence: 2,
  type: "EFFECT_APPLIED",
  skillUseId: "su-1",
  sourceUnitId: "ally:1",
  details: {
    effectInstanceId: "ei-1",
    targetUnitId: "ally:1",
    sourceUnitId: "ally:1",
    effectActionDefinitionId: "ACT_ATK_UP",
    magnitude: 0.08,
    duplicate: false,
  },
});

const events = [skillStarted, applied];
const labeler = createEffectLabeler(catalog, roster, events);

function format(target: BattleLogEventResponse) {
  return formatEvent(target, roster, labeler);
}

function expectLabelled(
  target: BattleLogEventResponse,
  expected: { readonly label: string; readonly logicalNames: readonly string[] },
) {
  const presentation = format(target);
  expect(presentation.summary).toContain(expected.label);
  for (const logicalName of expected.logicalNames) {
    expect(presentation.summary).not.toContain(logicalName);
  }
  expect(presentation.logicalNames).toEqual(expected.logicalNames);
}

describe("イベントの要約の効果の表示名", () => {
  it("UI-UT-LBL-023: 効果の付与を付与元スキルと付与時点の量で表し、論理名をlogicalNamesへ回す", () => {
    expectLabelled(applied, {
      label: "効果「【約束】エー-AS1-攻撃力+8%」",
      logicalNames: ["ACT_ATK_UP"],
    });
  });

  it("UI-UT-LBL-024: 状態の付与は状態種別を本文に残さず、表示名の状態名で表す", () => {
    const presentation = format(
      event({
        sequence: 3,
        type: "EFFECT_APPLIED",
        skillUseId: "su-1",
        sourceUnitId: "ally:1",
        details: {
          effectInstanceId: "ei-stun",
          targetUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_STUN",
          statusKind: "STUN",
          duplicate: false,
        },
      }),
    );
    expect(presentation.summary).toContain("ビーへ効果「【約束】エー-AS1-気絶」を付与しました");
    expect(presentation.logicalNames).toEqual(["ACT_STUN"]);
  });

  it("UI-UT-LBL-025: 付与拒否は拒否された付与の付与元スキルで表す", () => {
    expectLabelled(
      event({
        sequence: 3,
        type: "EFFECT_APPLICATION_REJECTED",
        skillUseId: "su-1",
        sourceUnitId: "ally:1",
        details: {
          battleUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_STUN",
          sourceUnitId: "ally:1",
          blockingEffectInstanceId: "ei-immune",
          reason: "IMMUNE",
          statusKind: "STUN",
        },
      }),
      { label: "効果「【約束】エー-AS1-気絶」", logicalNames: ["ACT_STUN"] },
    );
  });

  it.each(["EFFECT_EXPIRED", "EFFECT_REMOVED"])(
    "UI-UT-LBL-026: %s はインスタンスの付与で表す",
    (type) => {
      expectLabelled(
        event({
          sequence: 9,
          type,
          details: {
            effectInstanceId: "ei-1",
            battleUnitId: "ally:1",
            effectActionDefinitionId: "ACT_ATK_UP",
            kindKey: "ACT_ATK_UP",
            reason: "DURATION",
            linkedEffectGroupId: null,
            cascaded: false,
          },
        }),
        { label: "効果「【約束】エー-AS1-攻撃力+8%」", logicalNames: ["ACT_ATK_UP"] },
      );
    },
  );

  it.each([
    ["EFFECT_DURATION_REDUCED", "unit", "TURN"],
    ["EFFECT_CONSUMPTION_CHANGED", "kind", "HIT"],
  ])("UI-UT-LBL-027: %s はインスタンスIDではなく表示名で表す", (type, unitKey, unitValue) => {
    expectLabelled(
      event({
        sequence: 9,
        type,
        details: {
          battleUnitId: "ally:1",
          effectInstanceId: "ei-1",
          [unitKey]: unitValue,
          before: 2,
          after: 1,
        },
      }),
      { label: "効果「【約束】エー-AS1-攻撃力+8%」", logicalNames: ["ACT_ATK_UP"] },
    );
  });

  it("UI-UT-LBL-028: 採用中の効果の入れ替わりは前後のインスタンスを表示名で表し、同種グループ鍵を本文に出さない", () => {
    expectLabelled(
      event({
        sequence: 9,
        type: "EFFECTIVE_EFFECT_CHANGED",
        details: { battleUnitId: "ally:1", kindKey: "ACT_ATK_UP", after: "ei-1" },
      }),
      { label: "なし → 【約束】エー-AS1-攻撃力+8%", logicalNames: ["ACT_ATK_UP"] },
    );
  });

  it("UI-UT-LBL-029: 肩代わり・致死耐え・統合の要因効果を表示名で表す", () => {
    expectLabelled(
      event({
        sequence: 9,
        type: "DAMAGE_REDIRECTED",
        details: {
          effectActionDefinitionId: "ACT_HIT",
          hitIndex: 0,
          reason: "COVER",
          originalTargetUnitId: "ally:1",
          newTargetUnitId: "enemy:1",
          effectInstanceId: "ei-cover",
          causeEffectActionDefinitionId: "ACT_COVER",
        },
      }),
      { label: "要因: かばう", logicalNames: ["ACT_COVER"] },
    );
    expectLabelled(
      event({
        sequence: 10,
        type: "LETHAL_DAMAGE_SURVIVED",
        details: {
          effectInstanceId: "ei-survive",
          effectActionDefinitionId: "ACT_SURVIVE",
          battleUnitId: "ally:1",
          lethalDamage: 100,
          hpBefore: 50,
          survivalHp: 1,
        },
      }),
      { label: "（戦闘不能耐性）", logicalNames: ["ACT_SURVIVE"] },
    );
    expectLabelled(
      event({
        sequence: 11,
        type: "EFFECT_MERGED",
        details: {
          effectInstanceId: "ei-poison",
          battleUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_POISON",
          reason: "POISON_REAPPLY",
          magnitudeBefore: 1,
          magnitudeAfter: 2,
        },
      }),
      { label: "効果「継続ダメージ」", logicalNames: ["ACT_POISON"] },
    );
  });
});

describe("イベントの要約のスキルの表示名", () => {
  it.each([
    ["COOLDOWN_STARTED", { initialRemaining: 3 }],
    ["COOLDOWN_REDUCED", { before: 3, after: 2 }],
    ["COOLDOWN_COMPLETED", {}],
    ["CHARGE_STARTED", {}],
    ["CHARGE_RELEASED", {}],
    ["CHARGE_CANCELLED", { reason: "STUNNED" }],
    ["CHARGE_HELD_BY_FREEZE", {}],
  ])("UI-UT-LBL-030: %s のスキルをキャラ正式名-スキル種別番号で表す", (type, extra) => {
    expectLabelled(
      event({
        sequence: 9,
        type,
        details: { actorUnitId: "ally:1", skillDefinitionId: "SKL_A_AS1", ...extra },
      }),
      { label: "「【約束】エー-AS1」", logicalNames: ["SKL_A_AS1"] },
    );
  });

  it.each([
    ["PASSIVE_ACTIVATED", { ppBefore: 2, ppAfter: 1, exBefore: 0, exAfter: 10 }],
    ["PASSIVE_RESOLVED", { resolvedStepCount: 2 }],
    ["PASSIVE_INTERRUPTED", { reason: "DEFEATED", unresolvedEffectCount: 1 }],
    ["PASSIVE_POINT_CONSUMED", { before: 2, after: 1, consumedAmount: 1 }],
  ])("UI-UT-LBL-031: %s のパッシブスキルをキャラ正式名-スキル種別番号で表す", (type, extra) => {
    expectLabelled(
      event({
        sequence: 9,
        type,
        details: { actorUnitId: "ally:1", skillDefinitionId: "SKL_A_PS1", ...extra },
      }),
      { label: "パッシブスキル「【約束】エー-PS1」", logicalNames: ["SKL_A_PS1"] },
    );
  });

  it("UI-UT-LBL-032: 暗闇によるMISSのスキルを表示名で表す", () => {
    expectLabelled(
      event({
        sequence: 9,
        type: "SKILL_MISSED",
        sourceUnitId: "ally:1",
        details: { skillDefinitionId: "SKL_A_AS1", missedByEffectInstanceIds: ["ei-blind"] },
      }),
      { label: "スキル「【約束】エー-AS1」", logicalNames: ["SKL_A_AS1"] },
    );
  });

  it("UI-UT-LBL-051: 暗闇によるMISSの効果を表示名で表し、判定を共有する組はスキルと組の名前で表す", () => {
    const missed = (details: Record<string, unknown>) =>
      event({
        sequence: 9,
        type: "EFFECT_MISSED",
        sourceUnitId: "ally:1",
        details: {
          skillDefinitionId: "SKL_A_AS1",
          blindnessCheckGroupIndex: 0,
          missedByEffectInstanceIds: ["ei-blind"],
          ...details,
        },
      });
    expectLabelled(missed({ effectActionDefinitionId: "ACT_ATK_UP" }), {
      label: "効果「【約束】エー-攻撃力+10%」が暗闇によりMISSしました（1件の暗闇）",
      logicalNames: ["SKL_A_AS1", "ACT_ATK_UP"],
    });
    expectLabelled(
      missed({
        attackKey: "MAIN",
        blindnessGroupKey: "SPLIT",
        checkedEffectActionDefinitionId: "ACT_ATK_UP",
      }),
      {
        label: "スキル「【約束】エー-AS1」の効果（SPLIT）が暗闇によりMISSしました",
        logicalNames: ["SKL_A_AS1"],
      },
    );
  });

  it("UI-UT-LBL-033: 表示名の解決器を渡さなければ、スキル種別番号の位置に論理名を出す", () => {
    const presentation = formatEvent(
      event({
        sequence: 9,
        type: "COOLDOWN_COMPLETED",
        details: { actorUnitId: "ally:1", skillDefinitionId: "SKL_A_AS1" },
      }),
      roster,
    );
    expect(presentation.summary).toContain("「【約束】エー-SKL_A_AS1」");
  });

  it("UI-UT-LBL-034: スキル・効果を名指ししないイベントはlogicalNamesを持たない", () => {
    expect(format(event({ sequence: 9, type: "TURN_STARTED" })).logicalNames).toBeUndefined();
  });

  it("UI-UT-LBL-044: 付与拒否は拒否した免疫効果の論理名もlogicalNamesへ回す", () => {
    const immunity = event({
      sequence: 5,
      type: "EFFECT_APPLIED",
      skillUseId: "su-1",
      sourceUnitId: "ally:1",
      details: {
        effectInstanceId: "ei-immune",
        targetUnitId: "enemy:1",
        effectActionDefinitionId: "ACT_IMMUNE",
        duplicate: false,
      },
    });
    const rejected = event({
      sequence: 6,
      type: "EFFECT_APPLICATION_REJECTED",
      skillUseId: "su-1",
      sourceUnitId: "ally:1",
      details: {
        battleUnitId: "enemy:1",
        effectActionDefinitionId: "ACT_STUN",
        sourceUnitId: "ally:1",
        blockingEffectInstanceId: "ei-immune",
        reason: "IMMUNE",
      },
    });
    const local = createEffectLabeler(
      {
        ...catalog,
        effects: [
          ...(catalog.effects ?? []),
          { effectActionDefinitionId: "ACT_IMMUNE", kind: "EFFECT_IMMUNITY" },
        ],
      },
      roster,
      [...events, immunity, rejected],
    );
    const presentation = formatEvent(rejected, roster, local);
    expect(presentation.summary).toContain("拒否した効果: 【約束】エー-AS1-効果無効");
    expect(presentation.logicalNames).toEqual(["ACT_STUN", "ACT_IMMUNE"]);
  });

  it("UI-UT-LBL-045: 毒の統合と統合後の失効は統合で採られた付与で表し、統合前の残り回数の変化は統合前の付与で表す", () => {
    const poisonCatalog: EffectLabelCatalog = {
      ...catalog,
      skills: [...(catalog.skills ?? []), { skillDefinitionId: "SKL_B_AS2", slotLabel: "AS2" }],
      effects: [
        ...(catalog.effects ?? []),
        { effectActionDefinitionId: "ACT_POISON_B", kind: "APPLY_CONTINUOUS_DAMAGE" },
      ],
    };
    const poisonEvents = [
      skillStarted,
      event({
        sequence: 2,
        type: "EFFECT_APPLIED",
        skillUseId: "su-1",
        sourceUnitId: "ally:1",
        details: {
          effectInstanceId: "ei-p",
          targetUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_POISON",
          duplicate: false,
        },
      }),
      event({
        sequence: 3,
        type: "EFFECT_DURATION_REDUCED",
        details: {
          battleUnitId: "enemy:1",
          effectInstanceId: "ei-p",
          unit: "TURN",
          before: 3,
          after: 2,
        },
      }),
      event({
        sequence: 4,
        type: "SKILL_USE_STARTED",
        skillUseId: "su-2",
        sourceUnitId: "enemy:1",
        details: { skillDefinitionId: "SKL_B_AS2" },
      }),
      event({
        sequence: 5,
        type: "EFFECT_MERGED",
        skillUseId: "su-2",
        sourceUnitId: "enemy:1",
        details: {
          effectInstanceId: "ei-p",
          battleUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_POISON_B",
          reason: "POISON_REAPPLY",
          magnitudeBefore: 0.05,
          magnitudeAfter: 0.1,
          tickDamageBefore: 50,
          tickDamageAfter: 100,
        },
      }),
      event({
        sequence: 6,
        type: "EFFECT_EXPIRED",
        details: {
          effectInstanceId: "ei-p",
          battleUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_POISON_B",
          kindKey: "POISON",
          reason: "DURATION",
          linkedEffectGroupId: null,
          cascaded: false,
        },
      }),
    ];
    const local = createEffectLabeler(poisonCatalog, roster, poisonEvents);
    const [, , reduced, , mergedEvent, expired] = poisonEvents;

    expect(formatEvent(reduced!, roster, local).summary).toContain(
      "効果「【約束】エー-AS1-継続ダメージ」",
    );
    expect(formatEvent(reduced!, roster, local).logicalNames).toEqual(["ACT_POISON"]);
    expect(formatEvent(mergedEvent!, roster, local).summary).toContain(
      "効果「ビー-AS2-継続ダメージ」",
    );
    expect(formatEvent(expired!, roster, local).summary).toContain("効果「ビー-AS2-継続ダメージ」");
    expect(formatEvent(expired!, roster, local).logicalNames).toEqual(["ACT_POISON_B"]);
  });
});
